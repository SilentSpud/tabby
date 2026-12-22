//! Social login against mocked providers: Django-shaped rows keep their user (plan §3.4), and bugs B3, B10, B14
//! and B15 against their `fixtures/bugs/<id>.json`.
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use http::{Request, Response, StatusCode, header};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use sea_orm::{ActiveModelTrait, ActiveValue::Set, DatabaseConnection, EntityTrait, PaginatorTrait};
use serde_json::{Value, json};
use tabby_core::config::Settings;
use tabby_core::entities::{social_auth, user};
use tabby_core::{db, mfa, oauth, util};
use tabby_server::{AppState, build_router};
use tower::ServiceExt;
use url::Url;
use wiremock::matchers::{method, path, path_regex};
use wiremock::{Mock, MockServer, ResponseTemplate};

mod mock_github;

const TENANT: &str = "contoso.test";
const TENANT_ID: &str = "11111111-2222-3333-4444-555555555555";
const AUTH0_DOMAIN: &str = "tenant.auth0.test";

type Jar = BTreeMap<String, String>;

/// Lets a test choose what the mock IdP's token and userinfo endpoints answer.
#[derive(Clone, Default)]
struct Slots {
    id_token: Arc<Mutex<String>>,
    userinfo: Arc<Mutex<Value>>,
}

struct Env {
    app: Router,
    db: DatabaseConnection,
    host: &'static str,
    idp: MockServer,
    slots: Slots,
    settings: Arc<Settings>,
    _github: MockServer,
}

fn bug(id: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/bugs/{id}.json"));
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

fn jwks() -> Value {
    serde_json::from_str(include_str!("oauth/test-only-jwks.json")).unwrap()
}

fn mint(claims: Value) -> String {
    let key = EncodingKey::from_rsa_pem(include_bytes!("oauth/test-only-rsa.pem")).unwrap();
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some("test-key".into());
    jsonwebtoken::encode(&header, &claims, &key).unwrap()
}

async fn idp(slots: &Slots) -> MockServer {
    let server = MockServer::start().await;
    let base = server.uri();
    let docs = [
        ("/oidc", format!("{base}/oidc"), format!("{base}/oidc")),
        ("/auth0", format!("https://{AUTH0_DOMAIN}/"), format!("https://{AUTH0_DOMAIN}")),
        (
            "/mslogin/contoso.test",
            format!("https://sts.windows.net/{TENANT_ID}/"),
            format!("https://login.microsoftonline.com/{TENANT}"),
        ),
    ];
    for (prefix, issuer, public) in docs {
        let doc = json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{public}/authorize"),
            "token_endpoint": format!("{public}/token"),
            "userinfo_endpoint": format!("{public}/userinfo"),
            "jwks_uri": format!("{public}/jwks"),
        });
        Mock::given(method("GET"))
            .and(path(format!("{prefix}/.well-known/openid-configuration")))
            .respond_with(ResponseTemplate::new(200).set_body_json(doc))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path(format!("{prefix}/jwks")))
            .respond_with(ResponseTemplate::new(200).set_body_json(jwks()))
            .mount(&server)
            .await;
    }
    let s = slots.clone();
    Mock::given(method("POST"))
        .and(path_regex("/token$"))
        .respond_with(move |_: &wiremock::Request| {
            ResponseTemplate::new(200).set_body_json(json!({
                "access_token": "at-123",
                "token_type": "Bearer",
                "expires_in": 3600,
                "refresh_token": "rt-123",
                "id_token": s.id_token.lock().unwrap().clone(),
            }))
        })
        .mount(&server)
        .await;
    let s = slots.clone();
    Mock::given(method("GET"))
        .and(path_regex("/(userinfo|oauth2/v3/userinfo|v1\\.0/me|api/v4/user)$"))
        .respond_with(move |_: &wiremock::Request| {
            ResponseTemplate::new(200).set_body_json(s.userinfo.lock().unwrap().clone())
        })
        .mount(&server)
        .await;
    server
}

async fn env_with(extra: &[(&str, &str)]) -> Env {
    let idp_slots = Slots::default();
    let idp = idp(&idp_slots).await;
    let github = mock_github::start().await;
    let oidc = format!("{}/oidc", idp.uri());
    let mut vars: HashMap<String, String> = [
        ("DATABASE_URL", "sqlite://:memory:"),
        ("SECRET_KEY", "oauth-test"),
        ("SOCIAL_AUTH_GITHUB_KEY", "gh-client"),
        ("SOCIAL_AUTH_GITHUB_SECRET", "gh-secret"),
        ("SOCIAL_AUTH_GITLAB_KEY", "gl-client"),
        ("SOCIAL_AUTH_GITLAB_SECRET", "gl-secret"),
        ("SOCIAL_AUTH_GOOGLE_OAUTH2_KEY", "google-client"),
        ("SOCIAL_AUTH_GOOGLE_OAUTH2_SECRET", "google-secret"),
        ("SOCIAL_AUTH_MICROSOFT_GRAPH_KEY", "ms-client"),
        ("SOCIAL_AUTH_MICROSOFT_GRAPH_SECRET", "ms-secret"),
        ("SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_KEY", "azure-client"),
        ("SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_SECRET", "azure-secret"),
        ("SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_TENANT_ID", TENANT),
        ("SOCIAL_AUTH_AUTH0_KEY", "auth0-client"),
        ("SOCIAL_AUTH_AUTH0_SECRET", "auth0-secret"),
        ("SOCIAL_AUTH_AUTH0_DOMAIN", AUTH0_DOMAIN),
        ("SOCIAL_AUTH_OIDC_KEY", "oidc-client"),
        ("SOCIAL_AUTH_OIDC_SECRET", "oidc-secret"),
        ("SOCIAL_AUTH_OIDC_OIDC_ENDPOINT", &oidc),
    ]
    .iter()
    .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
    .collect();
    vars.extend(extra.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())));
    let settings = Settings::from_env(&|k| vars.get(k).cloned()).unwrap();
    let conn = db::connect(&settings.database_url).await.unwrap();
    db::migrate(&conn).await.unwrap();
    let mut state = AppState::new(settings, conn.clone());
    let base = idp.uri();
    state.oauth = Arc::new(
        mock_github::client(state.settings.clone(), &github)
            .with_rewrite("https://gitlab.com/", format!("{base}/gitlab/"))
            .with_rewrite("https://oauth2.googleapis.com/", format!("{base}/google/"))
            .with_rewrite("https://www.googleapis.com/", format!("{base}/google/"))
            .with_rewrite("https://login.microsoftonline.com/", format!("{base}/mslogin/"))
            .with_rewrite("https://graph.microsoft.com/", format!("{base}/graph/"))
            .with_rewrite(format!("https://{AUTH0_DOMAIN}/"), format!("{base}/auth0/")),
    );
    let host = if vars.contains_key("FRONTEND_URL") { "tabby-split" } else { "tabby-bugs" };
    let settings = state.settings.clone();
    Env { app: build_router(state), db: conn, host, idp, slots: idp_slots, settings, _github: github }
}

async fn env() -> Env {
    env_with(&[]).await
}

fn cookies_of(res: &Response<Body>) -> Vec<(String, String, bool)> {
    res.headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|v| {
            let v = v.to_str().unwrap();
            let (pair, attrs) = v.split_once(';').unwrap_or((v, ""));
            let (name, value) = pair.split_once('=').unwrap();
            (name.to_owned(), value.trim_matches('"').to_owned(), attrs.contains("Max-Age=0"))
        })
        .collect()
}

impl Env {
    async fn get(&self, path: &str, jar: &mut Jar) -> Response<Body> {
        self.get_with(path, &[], jar).await
    }

    async fn get_with(&self, path: &str, headers: &[(&str, &str)], jar: &mut Jar) -> Response<Body> {
        let mut req = Request::get(path).header(header::HOST, self.host);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        if !jar.is_empty() {
            let cookies: Vec<String> = jar.iter().map(|(k, v)| format!("{k}={v}")).collect();
            req = req.header(header::COOKIE, cookies.join("; "));
        }
        let res = self.app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
        for (name, value, expired) in cookies_of(&res) {
            if expired {
                jar.remove(&name);
            } else {
                jar.insert(name, value);
            }
        }
        res
    }

    /// The login redirect; returns the provider URL's query.
    async fn start(&self, provider: &str, next: Option<&str>, jar: &mut Jar) -> HashMap<String, String> {
        let mut p = format!("/api/1/auth/social/login/{provider}/");
        if let Some(n) = next {
            p.push_str(&format!("?next={}", url::form_urlencoded::byte_serialize(n.as_bytes()).collect::<String>()));
        }
        let res = self.get(&p, jar).await;
        assert_eq!(res.status(), StatusCode::FOUND, "{provider} login");
        let location = Url::parse(res.headers()[header::LOCATION].to_str().unwrap()).unwrap();
        location.query_pairs().into_owned().collect()
    }

    async fn callback(&self, provider: &str, code: &str, state: &str, jar: &mut Jar) -> Response<Body> {
        self.get(&format!("/api/1/auth/social/complete/{provider}/?code={code}&state={state}"), jar).await
    }

    /// A whole login; `id_token` gets the nonce from the authorize URL.
    async fn login(&self, provider: &str, code: &str, claims: Option<Value>, jar: &mut Jar) -> Response<Body> {
        let q = self.start(provider, None, jar).await;
        if let Some(mut claims) = claims {
            if let Some(n) = q.get("nonce") {
                claims["nonce"] = json!(n);
            }
            *self.slots.id_token.lock().unwrap() = mint(claims);
        }
        self.callback(provider, code, &q["state"], jar).await
    }

    /// A JSON POST with the jar's CSRF token, as the login page sends it.
    async fn post(&self, path: &str, body: Value, jar: &mut Jar) -> (StatusCode, Value) {
        let mut req = Request::post(path)
            .header(header::HOST, self.host)
            .header(header::CONTENT_TYPE, "application/json")
            .header("X-XSRF-TOKEN", jar.get("XSRF-TOKEN").cloned().unwrap_or_default());
        let cookies: Vec<String> = jar.iter().map(|(k, v)| format!("{k}={v}")).collect();
        req = req.header(header::COOKIE, cookies.join("; "));
        let res = self.app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        for (name, value, expired) in cookies_of(&res) {
            if expired {
                jar.remove(&name);
            } else {
                jar.insert(name, value);
            }
        }
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Turns on an authenticator for `user_id`; returns its base32 secret.
    async fn enrol(&self, user_id: i64) -> String {
        let u = user::Entity::find_by_id(user_id).one(&self.db).await.unwrap().unwrap();
        let setup = mfa::begin_totp(&self.db, &self.settings, &u).await.unwrap();
        mfa::confirm_totp(&self.db, &self.settings, &u, &totp_code(&setup.secret, 0)).await.unwrap();
        setup.secret
    }

    /// The session's pending second step, if any.
    async fn pending_mfa(&self, jar: &Jar) -> Option<Value> {
        let key = jar.get("sessionid")?;
        let row = tabby_core::entities::session::Entity::find_by_id(key.clone()).one(&self.db).await.unwrap()?;
        let data: Value = serde_json::from_str(&row.data).unwrap();
        Some(data["_mfa_pending"].clone()).filter(|p| !p.is_null())
    }

    fn userinfo(&self, v: Value) {
        *self.slots.userinfo.lock().unwrap() = v;
    }

    async fn counts(&self) -> (u64, u64) {
        (
            user::Entity::find().count(&self.db).await.unwrap(),
            social_auth::Entity::find().count(&self.db).await.unwrap(),
        )
    }

    async fn rows(&self) -> Vec<social_auth::Model> {
        social_auth::Entity::find().all(&self.db).await.unwrap()
    }

    /// Who the jar's session belongs to, read the way the auth layer does.
    async fn session_user(&self, jar: &Jar) -> Option<i64> {
        let key = jar.get("sessionid")?;
        let row = tabby_core::entities::session::Entity::find_by_id(key.clone()).one(&self.db).await.unwrap()?;
        let data: Value = serde_json::from_str(&row.data).unwrap();
        data["_auth_user_id"].as_str()?.parse().ok()
    }
}

/// A user as Django created it.
async fn django_user(db: &DatabaseConnection, username: &str, email: &str) -> user::Model {
    let now = util::now();
    user::ActiveModel {
        password: Set(util::unusable_password()),
        last_login: Set(None),
        is_superuser: Set(false),
        username: Set(username.into()),
        first_name: Set(String::new()),
        last_name: Set(String::new()),
        email: Set(email.into()),
        is_staff: Set(false),
        is_active: Set(true),
        date_joined: Set(now),
        active_version: Set(None),
        custom_connection_gateway: Set(None),
        custom_connection_gateway_token: Set(None),
        created_at: Set(now),
        modified_at: Set(now),
        active_config_id: Set(None),
        config_sync_token: Set(util::new_sync_token()),
        force_pro: Set(false),
        ..Default::default()
    }
    .insert(db)
    .await
    .unwrap()
}

/// A `social_auth_usersocialauth` row as social_django wrote it (`social-rows.json`).
async fn django_row(db: &DatabaseConnection, provider: &str, uid: &str, user_id: i64, extra: Value) {
    let now = util::now();
    social_auth::ActiveModel {
        provider: Set(provider.into()),
        uid: Set(uid.into()),
        extra_data: Set(extra.to_string()),
        user_id: Set(user_id),
        created: Set(now),
        modified: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await
    .unwrap();
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn claims(iss: &str, aud: &str, sub: &str, extra: Value) -> Value {
    let mut c = json!({"iss": iss, "aud": aud, "sub": sub, "iat": now(), "exp": now() + 300});
    c.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    c
}

/// Logs in through Rust as an account Django already linked, and checks §3.4's promise: same user, canonical uid,
/// no new rows.
async fn assert_adopted(
    e: &Env,
    provider: &str,
    legacy_uid: &str,
    canonical: &str,
    code: &str,
    id_token: Option<Value>,
) {
    let owner = django_user(&e.db, "owner", "owner@example.test").await;
    django_row(&e.db, provider, legacy_uid, owner.id, json!({"auth_time": 1, "access_token": "old"})).await;
    let before = e.counts().await;
    let mut jar = Jar::new();
    let res = e.login(provider, code, id_token, &mut jar).await;
    assert_eq!(res.status(), StatusCode::FOUND, "{provider}");
    assert_eq!(e.session_user(&jar).await, Some(owner.id), "{provider}: same app_user.id");
    assert_eq!(e.counts().await, before, "{provider}: no new rows");
    let row = &e.rows().await[0];
    assert_eq!((row.provider.as_str(), row.uid.as_str(), row.user_id), (provider, canonical, owner.id));
    let extra = row.extra();
    // Only GitHub's access token is kept, for the sponsor check; no provider's refresh or ID token is
    if provider == "github" {
        assert_eq!(extra["access_token"], json!("gho_frank"));
    } else {
        assert!(extra.get("access_token").is_none(), "{provider}: {extra:?}");
    }
    assert!(extra.get("refresh_token").is_none() && extra.get("id_token").is_none(), "{provider}: {extra:?}");
    assert!(extra["auth_time"].as_i64().unwrap() >= now() - 60, "{provider}: extra_data refreshed");
}

#[tokio::test]
async fn github_row_adopted() {
    let e = env().await;
    assert_adopted(&e, "github", "1005", "1005", "frank", None).await;
    let extra = e.rows().await[0].extra();
    for (k, v) in
        [("login", json!("frank")), ("id", json!(1005)), ("expires", Value::Null), ("token_type", json!("bearer"))]
    {
        assert_eq!(extra[k], v, "{k}");
    }
}

#[tokio::test]
async fn gitlab_row_adopted() {
    let e = env().await;
    e.userinfo(json!({"id": 42, "username": "gl", "email": "gl@example.test", "name": "Gil Lab", "confirmed_at": "2020-01-01"}));
    assert_adopted(&e, "gitlab", "42", "42", "c", None).await;
    let extra = e.rows().await[0].extra();
    assert_eq!((extra["id"].clone(), extra["expires"].clone()), (json!(42), json!(3600)));
}

#[tokio::test]
async fn google_email_uid_rewritten_to_sub() {
    let e = env().await;
    e.userinfo(json!({"sub": "1093", "email": "gina@example.test", "email_verified": true, "name": "Gina G"}));
    assert_adopted(&e, "google-oauth2", "gina@example.test", "1093", "c", None).await;
    // The second login finds the canonical row directly
    let mut jar = Jar::new();
    e.userinfo(json!({"sub": "1093", "email": "gina-new@example.test", "email_verified": true}));
    assert_eq!(e.login("google-oauth2", "c", None, &mut jar).await.status(), StatusCode::FOUND);
    assert_eq!(e.counts().await, (1, 1));
    let owner = user::Entity::find().one(&e.db).await.unwrap().unwrap();
    assert_eq!(owner.email, "owner@example.test", "social_core never updated the email");
}

#[tokio::test]
async fn microsoft_graph_row_adopted() {
    let e = env().await;
    e.userinfo(json!({"id": "graph-7", "userPrincipalName": "mo@contoso.test", "mail": null, "displayName": "Mo M"}));
    assert_adopted(&e, "microsoft-graph", "graph-7", "graph-7", "c", None).await;
}

#[tokio::test]
async fn azure_tenant_row_adopted() {
    let e = env().await;
    let iss = format!("https://sts.windows.net/{TENANT_ID}/");
    let c = claims(
        &iss,
        "azure-client",
        "az-sub",
        json!({"name": "Ann Azure", "upn": "ann@contoso.test", "groups": ["ops"]}),
    );
    assert_adopted(&e, "azuread-tenant-oauth2", "az-sub", "az-sub", "c", Some(c)).await;
    let extra = e.rows().await[0].extra();
    assert_eq!(extra["groups"], json!(["ops"]));
    assert_eq!(extra["first_name"], json!("Ann"));
}

#[tokio::test]
async fn auth0_row_adopted() {
    let e = env().await;
    let iss = format!("https://{AUTH0_DOMAIN}/");
    let c =
        claims(&iss, "auth0-client", "auth0|77", json!({"nickname": "zed", "email": "z@example.test", "picture": "p"}));
    assert_adopted(&e, "auth0", "auth0|77", "auth0|77", "c", Some(c)).await;
    assert_eq!(e.rows().await[0].extra()["picture"], json!("p"));
}

/// B14: generic OIDC works end to end; uid is userinfo's `sub`.
#[tokio::test]
async fn b14_generic_oidc_login() {
    let fixture = bug("B14");
    let e = env_with(&[("SOCIAL_AUTH_OIDC_GROUPS_CLAIM", "roles")]).await;
    let mut jar = Jar::new();
    let res = e.get(fixture["observed"]["request"]["path"].as_str().unwrap(), &mut jar).await;
    assert_eq!(json!(res.status().as_u16()), fixture["expected"]["status"]);
    let location = Url::parse(res.headers()[header::LOCATION].to_str().unwrap()).unwrap();
    assert_eq!(location.as_str().split('?').next().unwrap(), format!("{}/oidc/authorize", e.idp.uri()));
    let q: HashMap<String, String> = location.query_pairs().into_owned().collect();
    for k in ["state", "nonce", "code_challenge"] {
        assert!(q.get(k).is_some_and(|v| v.len() >= 32), "{k}");
    }
    assert_eq!(q["scope"], "openid profile email");
    let iss = format!("{}/oidc", e.idp.uri());
    let mut c = claims(&iss, "oidc-client", "oidc-sub-1", json!({"roles": ["admins"]}));
    c["nonce"] = json!(q["nonce"]);
    *e.slots.id_token.lock().unwrap() = mint(c);
    e.userinfo(json!({"sub": "oidc-sub-1", "preferred_username": "olga", "email": "olga@example.test", "email_verified": true, "name": "Olga O"}));
    let res = e.callback("oidc", "c", &q["state"], &mut jar).await;
    assert_eq!(res.status(), StatusCode::FOUND);
    assert_eq!(res.headers()[header::LOCATION], "/");
    let rows = e.rows().await;
    assert_eq!((rows[0].provider.as_str(), rows[0].uid.as_str()), ("oidc", "oidc-sub-1"));
    assert_eq!(rows[0].extra()["groups"], json!(["admins"]));
    assert_eq!(rows[0].extra()["id"], json!("oidc-sub-1"));
    let u = user::Entity::find_by_id(rows[0].user_id).one(&e.db).await.unwrap().unwrap();
    assert_eq!((u.username.as_str(), u.email.as_str(), u.first_name.as_str()), ("olga", "olga@example.test", "Olga"));
    assert_eq!(e.session_user(&jar).await, Some(u.id));
}

/// An ID token that fails any check logs nobody in and writes nothing.
#[tokio::test]
async fn oidc_rejects_bad_id_tokens() {
    let e = env().await;
    let iss = format!("{}/oidc", e.idp.uri());
    e.userinfo(json!({"sub": "s", "email": "x@example.test", "email_verified": true}));
    let hs256 = {
        let c = claims(&iss, "oidc-client", "s", json!({}));
        jsonwebtoken::encode(&Header::new(Algorithm::HS256), &c, &EncodingKey::from_secret(b"oidc-secret").unwrap())
            .unwrap()
    };
    let cases: Vec<(&str, Option<Value>, Option<String>)> = vec![
        ("wrong audience", Some(claims(&iss, "someone-else", "s", json!({}))), None),
        ("wrong issuer", Some(claims("https://evil.test", "oidc-client", "s", json!({}))), None),
        (
            "expired",
            Some(json!({"iss": iss, "aud": "oidc-client", "sub": "s", "iat": now() - 4000, "exp": now() - 3000})),
            None,
        ),
        (
            "too old",
            Some(json!({"iss": iss, "aud": "oidc-client", "sub": "s", "iat": now() - 3000, "exp": now() + 300})),
            None,
        ),
        ("wrong nonce", Some(claims(&iss, "oidc-client", "s", json!({"nonce": "other"}))), Some("keep".into())),
        ("userinfo sub differs", Some(claims(&iss, "oidc-client", "other-sub", json!({}))), None),
        ("hs256", None, Some(hs256)),
    ];
    for (what, c, raw) in cases {
        let mut jar = Jar::new();
        let q = e.start("oidc", None, &mut jar).await;
        let token = match (c, raw) {
            (Some(mut c), keep) => {
                if keep.is_none() {
                    c["nonce"] = json!(q["nonce"]);
                }
                mint(c)
            }
            (None, Some(raw)) => raw,
            _ => unreachable!(),
        };
        *e.slots.id_token.lock().unwrap() = token;
        let res = e.callback("oidc", "c", &q["state"], &mut jar).await;
        assert_eq!(res.status(), StatusCode::BAD_GATEWAY, "{what}");
        assert_eq!(e.counts().await, (0, 0), "{what}");
        assert_eq!(e.session_user(&jar).await, None, "{what}");
    }
}

/// B3: each payload from the fixture ends where `expected_location` says.
#[tokio::test]
async fn b3_next_rule() {
    let fixture = bug("B3");
    let split = env_with(&[("FRONTEND_URL", "https://frontend.test"), ("BACKEND_URL", "https://tabby-split")]).await;
    let same = env().await;
    for case in fixture["observed"]["cases"].as_array().unwrap() {
        let e = if case["variant"] == "tabby-split" { &split } else { &same };
        let next = case["next"].as_str().unwrap();
        let mut jar = Jar::new();
        let q = e.start("github", Some(next), &mut jar).await;
        let res = e.callback("github", "dave", &q["state"], &mut jar).await;
        assert_eq!(res.status(), StatusCode::FOUND, "{next}");
        assert_eq!(res.headers()[header::LOCATION], case["expected_location"].as_str().unwrap(), "{next}");
    }
}

/// B10: mallory's unverified copy of alice's address gets a new user, not alice's account.
#[tokio::test]
async fn b10_unverified_email_not_associated() {
    let fixture = bug("B10");
    assert_eq!(fixture["expected"]["logged_in_as"], "a new user, or refused");
    let e = env().await;
    let alice = django_user(&e.db, "alice", "alice@example.test").await;
    let mut jar = Jar::new();
    assert_eq!(e.login("github", "mallory", None, &mut jar).await.status(), StatusCode::FOUND);
    let who = e.session_user(&jar).await.unwrap();
    assert_ne!(who, alice.id);
    let mallory = user::Entity::find_by_id(who).one(&e.db).await.unwrap().unwrap();
    assert_eq!(
        (mallory.username.as_str(), mallory.email.as_str()),
        ("mallory", ""),
        "an unverified address is not stored"
    );

    // alice's own GitHub account, verified, does associate, case-insensitively
    let mut active: user::ActiveModel = alice.clone().into();
    active.email = Set(" Alice@Example.TEST ".into());
    active.update(&e.db).await.unwrap();
    let mut jar = Jar::new();
    e.login("github", "alice-gh", None, &mut jar).await;
    assert_eq!(e.session_user(&jar).await, Some(alice.id));
}

#[tokio::test]
async fn ambiguous_verified_email_refused() {
    let e = env().await;
    django_user(&e.db, "d1", "dave@example.test").await;
    django_user(&e.db, "d2", "DAVE@example.test").await;
    let mut jar = Jar::new();
    let res = e.login("github", "dave", None, &mut jar).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    assert!(String::from_utf8_lossy(&body).contains("contact your administrator"));
    assert_eq!(e.counts().await, (2, 0));
    assert_eq!(e.session_user(&jar).await, None);
}

/// Connect a second account while logged in, then try one that belongs to someone else (B15's setup).
#[tokio::test]
async fn b15_connect_and_github_links() {
    let fixture = bug("B15");
    assert!(fixture["expected"]["rule"].as_str().unwrap().contains("github_username from the oldest"));
    let e = env().await;
    let mut jar = Jar::new();
    e.login("github", "dave", None, &mut jar).await;
    let dave = e.session_user(&jar).await.unwrap();
    let xsrf = jar["XSRF-TOKEN"].clone();
    let res = e.login("github", "carol-gh", None, &mut jar).await;
    assert_eq!(res.status(), StatusCode::FOUND);
    assert_eq!(e.session_user(&jar).await, Some(dave), "still dave");
    assert_eq!(jar["XSRF-TOKEN"], xsrf, "no login, so no CSRF rotation");
    let links = oauth::github_links(&e.db, dave).await.unwrap();
    let logins: Vec<_> = links.iter().map(|l| l.login.as_deref().unwrap()).collect();
    assert_eq!(logins, ["dave", "carol-gh"]);
    assert_eq!(links[1].access_token.as_deref(), Some("gho_carol-gh"));
    assert!(!format!("{links:?}").contains("gho_"), "Debug redacts tokens");

    let mut other = Jar::new();
    e.login("github", "erin", None, &mut other).await;
    let before = e.counts().await;
    let res = e.login("github", "erin", None, &mut jar).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN, "already associated");
    assert_eq!(e.counts().await, before);
    assert_eq!(e.session_user(&jar).await, Some(dave));
}

#[tokio::test]
async fn state_checks() {
    let e = env().await;
    // No login started
    let mut jar = Jar::new();
    assert_eq!(e.callback("github", "dave", "x", &mut jar).await.status(), StatusCode::BAD_REQUEST);
    // Wrong state, and the pending login is gone afterwards
    let q = e.start("github", None, &mut jar).await;
    assert_eq!(e.callback("github", "dave", "forged", &mut jar).await.status(), StatusCode::BAD_REQUEST);
    assert_eq!(e.callback("github", "dave", &q["state"], &mut jar).await.status(), StatusCode::BAD_REQUEST);
    // A callback can't be replayed
    let q = e.start("github", None, &mut jar).await;
    let first = e.callback("github", "dave", &q["state"], &mut jar).await;
    assert_eq!(first.status(), StatusCode::FOUND);
    assert!(cookies_of(&first).iter().any(|c| c.0 == "XSRF-TOKEN"), "CSRF token rotated at login");
    assert_eq!(e.callback("github", "dave", &q["state"], &mut jar).await.status(), StatusCode::BAD_REQUEST);
    assert_eq!(e.counts().await, (1, 1));
    // The provider refusing the code
    let q = e.start("github", None, &mut jar).await;
    assert_eq!(e.callback("github", "nobody", &q["state"], &mut jar).await.status(), StatusCode::BAD_GATEWAY);
    // Cancelled at the provider
    let q = e.start("github", None, &mut jar).await;
    let res =
        e.get(&format!("/api/1/auth/social/complete/github/?error=access_denied&state={}", q["state"]), &mut jar).await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

fn session_row(e: &Env, jar: &Jar) -> impl std::future::Future<Output = tabby_core::entities::session::Model> {
    let key = jar["sessionid"].clone();
    let db = e.db.clone();
    async move { tabby_core::entities::session::Entity::find_by_id(key).one(&db).await.unwrap().unwrap() }
}

#[tokio::test]
async fn pending_sessions_expire_within_an_hour() {
    let e = env().await;
    let mut jar = Jar::new();
    let q = e.start("github", None, &mut jar).await;
    let pending = session_row(&e, &jar).await;
    let left = pending.expiry_date - util::now();
    assert!(left <= chrono::Duration::hours(1) && left > chrono::Duration::minutes(59), "{left}");
    assert_eq!(pending.user_id, None);

    // Logging in moves it to a new key with the full two weeks and the user on the row
    assert_eq!(e.callback("github", "dave", &q["state"], &mut jar).await.status(), StatusCode::FOUND);
    let row = session_row(&e, &jar).await;
    assert_ne!(row.id, pending.id);
    assert!(row.expiry_date - util::now() > chrono::Duration::days(13));
    assert_eq!(row.user_id, e.session_user(&jar).await);
    // Starting another login (connecting an account) while logged in keeps the full age
    e.start("gitlab", None, &mut jar).await;
    assert!(session_row(&e, &jar).await.expiry_date - util::now() > chrono::Duration::days(13));

    // The cleanup takes expired pending rows and nothing else
    let mut other = Jar::new();
    e.start("github", None, &mut other).await;
    let stale = session_row(&e, &other).await;
    let mut am: tabby_core::entities::session::ActiveModel = stale.clone().into();
    am.expiry_date = Set(util::now() - chrono::Duration::seconds(1));
    am.update(&e.db).await.unwrap();
    assert_eq!(tabby_server::session::delete_expired(&e.db).await.unwrap(), 1);
    assert!(tabby_core::entities::session::Entity::find_by_id(stale.id).one(&e.db).await.unwrap().is_none());
    assert!(e.session_user(&jar).await.is_some());
}

#[tokio::test]
async fn logout_everywhere_ends_every_session() {
    let e = env().await;
    let (mut laptop, mut phone, mut other) = (Jar::new(), Jar::new(), Jar::new());
    e.login("github", "dave", None, &mut laptop).await;
    e.login("github", "dave", None, &mut phone).await;
    e.login("github", "erin", None, &mut other).await;
    let dave = e.session_user(&laptop).await.unwrap();
    assert_eq!(e.session_user(&phone).await, Some(dave));

    let post = |jar: &Jar, csrf: bool| {
        let cookies: Vec<String> = jar.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let mut req = Request::post("/api/1/auth/logout-everywhere")
            .header(header::HOST, e.host)
            .header(header::COOKIE, cookies.join("; "));
        if csrf {
            req = req.header("x-xsrf-token", jar.get("XSRF-TOKEN").cloned().unwrap_or_default());
        }
        e.app.clone().oneshot(req.body(Body::empty()).unwrap())
    };
    // CSRF applies, and a sync token can't do it
    assert_eq!(post(&laptop, false).await.unwrap().status(), StatusCode::FORBIDDEN);
    let u = user::Entity::find_by_id(dave).one(&e.db).await.unwrap().unwrap();
    let (u, token) = tabby_core::users::regenerate_sync_token(&e.db, u).await.unwrap();
    let res = e
        .app
        .clone()
        .oneshot(
            Request::post("/api/1/auth/logout-everywhere")
                .header(header::HOST, e.host)
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert_eq!(e.session_user(&phone).await, Some(dave));

    let res = post(&laptop, true).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(cookies_of(&res).iter().any(|(name, _, expired)| name == "sessionid" && *expired));
    assert_eq!(e.session_user(&laptop).await, None);
    assert_eq!(e.session_user(&phone).await, None);
    assert!(e.session_user(&other).await.is_some(), "other users stay logged in");
    // The sync token is not a session and keeps working
    let res = e.get_with("/api/1/user", &[("authorization", &format!("Bearer {token}"))], &mut Jar::new()).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(u.id, dave);
}

#[tokio::test]
async fn cookies_are_secure_behind_an_https_proxy() {
    let e = env().await;
    let set_cookies = |res: &Response<Body>| -> Vec<String> {
        res.headers().get_all(header::SET_COOKIE).iter().map(|v| v.to_str().unwrap().to_owned()).collect()
    };
    for (proto, secure) in [("http", false), ("https", true)] {
        let mut jar = Jar::new();
        let h = [("x-forwarded-proto", proto)];
        let res = e.get_with("/api/1/auth/social/login/github/", &h, &mut jar).await;
        let state = Url::parse(res.headers()[header::LOCATION].to_str().unwrap())
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .unwrap()
            .1
            .into_owned();
        let res =
            e.get_with(&format!("/api/1/auth/social/complete/github/?code=dave&state={state}"), &h, &mut jar).await;
        assert_eq!(res.status(), StatusCode::FOUND);
        let cookies = set_cookies(&res);
        for name in ["sessionid=", "XSRF-TOKEN="] {
            let c = cookies.iter().find(|c| c.starts_with(name)).unwrap_or_else(|| panic!("{name} {cookies:?}"));
            assert_eq!(c.ends_with("; Secure"), secure, "{proto}: {c}");
        }
    }
}

#[tokio::test]
async fn new_user_username_rules() {
    let e = env().await;
    django_user(&e.db, "dave", "someone@example.test").await;
    let mut jar = Jar::new();
    e.login("github", "dave", None, &mut jar).await;
    let u = user::Entity::find_by_id(e.session_user(&jar).await.unwrap()).one(&e.db).await.unwrap().unwrap();
    assert!(u.username.starts_with("dave") && u.username.len() == 4 + 16, "{}", u.username);
    assert_eq!((u.first_name.as_str(), u.last_name.as_str()), ("Dave", "Example"));
    assert!(u.config_sync_token.starts_with(util::SYNC_TOKEN_HASH_PREFIX), "new accounts store a hash");
    assert!(u.password.starts_with('!') && u.last_login.is_some());

    // Azure's username is the full name, cleaned
    let iss = format!("https://sts.windows.net/{TENANT_ID}/");
    let c = claims(&iss, "azure-client", "az-2", json!({"name": "Jörg Ünal", "upn": "j@contoso.test"}));
    let mut jar = Jar::new();
    e.login("azuread-tenant-oauth2", "c", Some(c), &mut jar).await;
    let u = user::Entity::find_by_id(e.session_user(&jar).await.unwrap()).one(&e.db).await.unwrap().unwrap();
    assert_eq!(u.username, "Jrgnal");
}

#[tokio::test]
async fn unconfigured_and_unknown_providers_404() {
    let e = env_with(&[("SOCIAL_AUTH_GITLAB_SECRET", "")]).await;
    let mut jar = Jar::new();
    for p in [
        "/api/1/auth/social/login/gitlab/",
        "/api/1/auth/social/login/nope/",
        "/api/1/auth/social/complete/gitlab/?code=c&state=s",
    ] {
        assert_eq!(e.get(p, &mut jar).await.status(), StatusCode::NOT_FOUND, "{p}");
    }
    let res = e.get("/api/1/auth/social/login/github?next=/app", &mut jar).await;
    assert_eq!(res.status(), StatusCode::MOVED_PERMANENTLY);
    assert_eq!(res.headers()[header::LOCATION], "/api/1/auth/social/login/github/?next=/app");
}

fn mint_with_kid(claims: Value, kid: Option<&str>) -> String {
    let key = EncodingKey::from_rsa_pem(include_bytes!("oauth/test-only-rsa.pem")).unwrap();
    let mut header = Header::new(Algorithm::RS256);
    header.kid = kid.map(str::to_owned);
    jsonwebtoken::encode(&header, &claims, &key).unwrap()
}

/// A generic OIDC provider of its own, with the given issuer and JWKS, answering the token and userinfo calls.
async fn custom_oidc(issuer: &dyn Fn(&str) -> String, keys: Value, slots: &Slots) -> MockServer {
    let server = MockServer::start().await;
    let base = format!("{}/realms/r", server.uri());
    let doc = json!({
        "issuer": issuer(&base),
        "authorization_endpoint": format!("{base}/authorize"),
        "token_endpoint": format!("{base}/token"),
        "userinfo_endpoint": format!("{base}/userinfo"),
        "jwks_uri": format!("{base}/certs"),
    });
    Mock::given(method("GET"))
        .and(path("/realms/r/.well-known/openid-configuration"))
        .respond_with(ResponseTemplate::new(200).set_body_json(doc))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/realms/r/certs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "keys": keys })))
        .mount(&server)
        .await;
    let s = slots.clone();
    Mock::given(method("POST"))
        .and(path("/realms/r/token"))
        .respond_with(move |_: &wiremock::Request| {
            ResponseTemplate::new(200).set_body_json(json!({
                "access_token": "at", "token_type": "Bearer", "id_token": s.id_token.lock().unwrap().clone(),
            }))
        })
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/realms/r/userinfo"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"sub": "kc-sub", "preferred_username": "kira"})))
        .mount(&server)
        .await;
    server
}

/// The test key as a JWK with `fields` changed; `n` set to garbage makes a key that verifies nothing.
fn jwk(fields: Value) -> Value {
    let mut k = jwks()["keys"][0].clone();
    for (name, v) in fields.as_object().unwrap() {
        if v.is_null() {
            k.as_object_mut().unwrap().remove(name);
        } else {
            k[name] = v.clone();
        }
    }
    k
}

const WRONG_N: &str = "s26JDnPHqcEh6UoBCAcnSM5nf5xUY2-gh_R0XMA73zkAmetM0D5EX08n4ifqDncOqnuQz2q2MT2yFsgV62p5zCRVNN7gouiUVhn8w-FI-K-Bkp0xAmA0zNIIsfZb9K9sXBlJIepcYYSV_x_LsWZVG-wqRrJfnFjqNH12s605yKVhD9MK_A_4VjXWfD_UjN24ykUvfLx4KFxbDuK3z_ulhqEl_oonG7_GHOiHcjIIR96myJvUMRyyPJWizrOUiScqn7q2U8hu4CXuUdU7i8xjde-39nTQ3EpkD2c_TjsxL9wfGMfq7x-cVLrsR4plC0eHRrhNdXyiQ5SBffFpLEodAA";

/// Logs in through a custom OIDC provider; the status of the callback, or of the login redirect if that fails.
async fn custom_login(keys: Value, kid: Option<&str>, issuer: impl Fn(&str) -> String) -> StatusCode {
    let slots = Slots::default();
    let kc = custom_oidc(&issuer, keys, &slots).await;
    let endpoint = format!("{}/realms/r", kc.uri());
    let e = env_with(&[("SOCIAL_AUTH_OIDC_OIDC_ENDPOINT", &endpoint)]).await;
    let mut jar = Jar::new();
    let res = e.get("/api/1/auth/social/login/oidc/", &mut jar).await;
    if res.status() != StatusCode::FOUND {
        return res.status();
    }
    let location = Url::parse(res.headers()[header::LOCATION].to_str().unwrap()).unwrap();
    let q: HashMap<String, String> = location.query_pairs().into_owned().collect();
    let iss = issuer(&endpoint);
    let c = claims(&iss, "oidc-client", "kc-sub", json!({"nonce": q["nonce"]}));
    *slots.id_token.lock().unwrap() = mint_with_kid(c, kid);
    let res = e.callback("oidc", "c", &q["state"], &mut jar).await;
    if res.status() == StatusCode::FOUND {
        assert!(e.session_user(&jar).await.is_some());
    }
    res.status()
}

/// Upstream #153: Keycloak's JWKS carries an encryption key beside the signing one. Only `use` sig (or absent)
/// keys whose `alg` and type fit the token's are candidates.
#[tokio::test]
async fn oidc_jwks_picks_the_signing_key() {
    let same = |b: &str| b.to_owned();
    let enc = jwk(json!({"use": "enc", "alg": "RSA-OAEP", "kid": "enc-key", "n": WRONG_N}));
    // No kid in the token: the encryption key doesn't make the choice ambiguous
    let keys = json!([enc, jwk(json!({"kid": null}))]);
    assert_eq!(custom_login(keys, None, same).await, StatusCode::FOUND, "no kid");
    // A shared kid: the encryption key listed first is skipped
    let enc_same_kid = jwk(json!({"use": "enc", "alg": "RSA-OAEP", "n": WRONG_N}));
    let keys = json!([enc_same_kid, jwk(json!({"use": null, "alg": null}))]);
    assert_eq!(custom_login(keys, Some("test-key"), same).await, StatusCode::FOUND, "shared kid");
    // A key for another algorithm is no candidate, even with the right kid
    let keys = json!([jwk(json!({"alg": "RS512"}))]);
    assert_eq!(custom_login(keys, Some("test-key"), same).await, StatusCode::BAD_GATEWAY, "alg mismatch");
    // Two signing keys and no kid stay ambiguous
    let keys = json!([jwk(json!({"kid": "a"})), jwk(json!({"kid": "b", "n": WRONG_N}))]);
    assert_eq!(custom_login(keys, None, same).await, StatusCode::BAD_GATEWAY, "ambiguous");
}

/// OIDC Discovery §4.3: the document must name the configured endpoint as issuer, give or take a trailing slash.
#[tokio::test]
async fn oidc_discovery_issuer_must_match() {
    let keys = || json!([jwk(json!({}))]);
    let slash = |b: &str| format!("{b}/");
    assert_eq!(custom_login(keys(), Some("test-key"), slash).await, StatusCode::FOUND, "trailing slash");
    let other = |_: &str| "https://evil.test/realms/r".to_owned();
    assert_eq!(custom_login(keys(), Some("test-key"), other).await, StatusCode::BAD_GATEWAY, "other issuer");
}

/// Behind a proxy that rewrites `Host`, the CSRF origin check and the OAuth callback both follow
/// `X-Forwarded-Host` (upstream #63, #54).
#[tokio::test]
async fn csrf_and_callback_follow_the_forwarded_host() {
    let e = env().await;
    let mut jar = Jar::new();
    e.login("github", "dave", None, &mut jar).await;
    let post = |headers: &[(&str, &str)]| {
        let cookies: Vec<String> = jar.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let mut req = Request::post("/api/1/auth/logout-everywhere")
            .header(header::HOST, "backend:8080")
            .header(header::COOKIE, cookies.join("; "))
            .header("x-xsrf-token", jar["XSRF-TOKEN"].clone());
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        e.app.clone().oneshot(req.body(Body::empty()).unwrap())
    };
    let origin = ("origin", "https://tabby.example.com");
    let res = post(&[origin]).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN, "Host alone doesn't name the browser's origin");
    let res = post(&[origin, ("x-forwarded-host", "evil.test")]).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN, "another forwarded host");
    let res = post(&[origin, ("x-forwarded-host", "tabby.example.com"), ("x-forwarded-proto", "https")]).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let h = [("x-forwarded-host", "tabby.example.com"), ("x-forwarded-proto", "https")];
    let res = e.get_with("/api/1/auth/social/login/github/", &h, &mut Jar::new()).await;
    let location = Url::parse(res.headers()[header::LOCATION].to_str().unwrap()).unwrap();
    let q: HashMap<String, String> = location.query_pairs().into_owned().collect();
    assert_eq!(q["redirect_uri"], "https://tabby.example.com/api/1/auth/social/complete/github/");
}

/// With `TRUSTED_PROXIES` set, only a listed peer may name the host and scheme: anyone else's forwarded headers
/// are dropped, so a spoofed one neither passes the CSRF origin check nor steers the callback.
#[tokio::test]
async fn forwarded_host_needs_a_trusted_peer() {
    let e = env_with(&[("TRUSTED_PROXIES", "10.0.0.0/8")]).await;
    let mut jar = Jar::new();
    e.login("github", "dave", None, &mut jar).await;
    let forwarded = [("x-forwarded-host", "tabby.example.com"), ("x-forwarded-proto", "https")];
    let send = |req: http::request::Builder, peer: &str| {
        let mut req = req.header(header::HOST, "backend:8080");
        for (k, v) in forwarded {
            req = req.header(k, v);
        }
        let mut req = req.body(Body::empty()).unwrap();
        req.extensions_mut().insert(axum::extract::ConnectInfo(peer.parse::<std::net::SocketAddr>().unwrap()));
        e.app.clone().oneshot(req)
    };
    let logout = || {
        let cookies: Vec<String> = jar.iter().map(|(k, v)| format!("{k}={v}")).collect();
        Request::post("/api/1/auth/logout-everywhere")
            .header(header::COOKIE, cookies.join("; "))
            .header("x-xsrf-token", jar["XSRF-TOKEN"].clone())
            .header("origin", "https://tabby.example.com")
    };
    let redirect_uri = |res: Response<Body>| {
        let location = Url::parse(res.headers()[header::LOCATION].to_str().unwrap()).unwrap();
        location.query_pairs().find(|(k, _)| k == "redirect_uri").unwrap().1.into_owned()
    };
    let login = || Request::get("/api/1/auth/social/login/github/");

    let res = send(logout(), "192.0.2.1:5000").await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN, "an untrusted peer's forwarded host is ignored");
    let res = send(login(), "192.0.2.1:5000").await.unwrap();
    assert!(!res.headers().contains_key(header::STRICT_TRANSPORT_SECURITY), "nor its forwarded proto");
    assert_eq!(redirect_uri(res), "http://backend:8080/api/1/auth/social/complete/github/");

    let res = send(login(), "10.0.0.2:5000").await.unwrap();
    assert!(res.headers().contains_key(header::STRICT_TRANSPORT_SECURITY));
    assert_eq!(redirect_uri(res), "https://tabby.example.com/api/1/auth/social/complete/github/");
    let res = send(logout(), "10.0.0.2:5000").await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "a trusted proxy's is honoured");
}

/// With `BACKEND_URL` set the callback comes from it, whatever the proxy forwards (upstream #118, #124).
#[tokio::test]
async fn backend_url_sets_the_callback() {
    let e =
        env_with(&[("FRONTEND_URL", "https://frontend.test"), ("BACKEND_URL", "https://api.example.com:8443/x")]).await;
    let res = e.get_with("/api/1/auth/social/login/github/", &[("x-forwarded-proto", "http")], &mut Jar::new()).await;
    let location = Url::parse(res.headers()[header::LOCATION].to_str().unwrap()).unwrap();
    let q: HashMap<String, String> = location.query_pairs().into_owned().collect();
    assert_eq!(q["redirect_uri"], "https://api.example.com:8443/api/1/auth/social/complete/github/");
}

/// The code `ahead` seconds from now; enrolment spent the current one.
fn totp_code(secret: &str, ahead: u64) -> String {
    let bytes = totp_rs::Secret::try_from_base32(secret).unwrap();
    let t = totp_rs::Builder::new().with_secret(bytes.as_ref()).build().unwrap();
    t.generate(now() as u64 + ahead).to_string()
}

/// Two-step login (plan §3.4b): a provider login only gets as far as the code, then lands on its `next`.
#[tokio::test]
async fn github_login_waits_for_the_second_step() {
    let e = env().await;
    let mut first = Jar::new();
    e.login("github", "dave", None, &mut first).await;
    let dave = e.session_user(&first).await.unwrap();
    let secret = e.enrol(dave).await;
    let users = e.counts().await;

    let mut jar = Jar::new();
    let q = e.start("github", Some("/?from=mfa"), &mut jar).await;
    let csrf_before = jar.get("XSRF-TOKEN").cloned();
    let pending_before = jar.get("sessionid").cloned();
    let res = e.callback("github", "dave", &q["state"], &mut jar).await;
    assert_eq!(res.status(), StatusCode::FOUND);
    assert_eq!(res.headers()[header::LOCATION], "/login", "the login page asks for the code");
    assert!(res.headers()[header::CACHE_CONTROL].to_str().unwrap().contains("no-store"));
    assert_eq!(e.session_user(&jar).await, None, "nobody is logged in yet");
    assert_ne!(jar.get("sessionid"), pending_before.as_ref(), "a new session key at the first step");
    assert_ne!(jar.get("XSRF-TOKEN"), csrf_before.as_ref(), "and a new CSRF token");
    let pending = e.pending_mfa(&jar).await.expect("a pending second step");
    assert_eq!(pending["user_id"], json!(dave));
    assert_eq!(e.counts().await, users, "no new user or link");

    let (status, _) = e.post("/api/1/auth/mfa/verify", json!({"method": "totp", "code": "000000"}), &mut jar).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(e.session_user(&jar).await, None);
    let code = totp_code(&secret, 30);
    let (status, body) = e.post("/api/1/auth/mfa/verify", json!({"method": "totp", "code": code}), &mut jar).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["next"], "/?from=mfa", "the login's own next, kept through the code");
    assert_eq!(e.session_user(&jar).await, Some(dave));
    assert!(e.pending_mfa(&jar).await.is_none());
}

#[tokio::test]
async fn oidc_login_waits_for_the_second_step() {
    let e = env().await;
    let iss = format!("{}/oidc", e.idp.uri());
    e.userinfo(json!({"sub": "oidc-sub-2", "preferred_username": "olga", "email": "olga@example.test", "email_verified": true}));
    let mut first = Jar::new();
    e.login("oidc", "c", Some(claims(&iss, "oidc-client", "oidc-sub-2", json!({}))), &mut first).await;
    let olga = e.session_user(&first).await.unwrap();
    e.enrol(olga).await;
    let recovery = mfa::regenerate_recovery(&e.db, olga).await.unwrap();

    let mut jar = Jar::new();
    let res = e.login("oidc", "c", Some(claims(&iss, "oidc-client", "oidc-sub-2", json!({}))), &mut jar).await;
    assert_eq!(res.headers()[header::LOCATION], "/login");
    assert_eq!(e.session_user(&jar).await, None);
    let (status, body) =
        e.post("/api/1/auth/mfa/verify", json!({"method": "recovery", "code": recovery[0]}), &mut jar).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["next"], "/");
    assert_eq!(e.session_user(&jar).await, Some(olga));
}

/// Linking another provider from a full session isn't a login, so it asks for nothing.
#[tokio::test]
async fn connecting_a_provider_needs_no_second_step() {
    let e = env().await;
    let mut jar = Jar::new();
    e.login("github", "dave", None, &mut jar).await;
    let dave = e.session_user(&jar).await.unwrap();
    e.enrol(dave).await;
    let res = e.login("github", "carol-gh", None, &mut jar).await;
    assert_eq!(res.status(), StatusCode::FOUND);
    assert_eq!(res.headers()[header::LOCATION], "/");
    assert_eq!(e.session_user(&jar).await, Some(dave));
    assert!(e.pending_mfa(&jar).await.is_none());
}

/// A pending login can't be finished with a code from someone else's account, nor by a forged request.
#[tokio::test]
async fn pending_oauth_login_needs_its_own_code_and_csrf() {
    let e = env().await;
    let (mut a, mut b) = (Jar::new(), Jar::new());
    e.login("github", "dave", None, &mut a).await;
    e.login("github", "erin", None, &mut b).await;
    let dave = e.session_user(&a).await.unwrap();
    let erin = e.session_user(&b).await.unwrap();
    e.enrol(dave).await;
    let erin_secret = e.enrol(erin).await;

    let mut jar = Jar::new();
    e.login("github", "dave", None, &mut jar).await;
    assert!(e.pending_mfa(&jar).await.is_some());
    let erins = totp_code(&erin_secret, 30);
    let (status, _) = e.post("/api/1/auth/mfa/verify", json!({"method": "totp", "code": erins}), &mut jar).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "erin's code doesn't pass for dave");

    // A cross-site form carries the session cookie but can't read the CSRF cookie to echo it
    let mut forged = jar.clone();
    forged.remove("XSRF-TOKEN");
    let (status, _) = e.post("/api/1/auth/mfa/verify", json!({"method": "totp", "code": "123456"}), &mut forged).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "no CSRF token");
    assert_eq!(e.session_user(&jar).await, None);
}
