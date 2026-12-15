//! Conditional config writes and setting changes against a real database: SQLite always; MariaDB and Postgres when
//! `TABBY_TEST_ADMIN_DATABASES` lists throwaway databases (comma-separated URLs). Rows are added, never reset.
use sea_orm::ActiveValue::Set;
use sea_orm::{ActiveModelTrait, DatabaseConnection};
use tabby_core::configs::{self, ConfigInput};
use tabby_core::entities::user;
use tabby_core::setting_changes::{Change, Segment, parse_document};
use tabby_core::{CoreError, db, util};

async fn add_user(db: &DatabaseConnection) -> user::Model {
    let now = util::now();
    user::ActiveModel {
        password: Set(util::unusable_password()),
        is_superuser: Set(false),
        username: Set(format!("configs-{}", util::random_string(8))),
        first_name: Set(String::new()),
        last_name: Set(String::new()),
        email: Set(String::new()),
        is_staff: Set(false),
        is_active: Set(true),
        date_joined: Set(now),
        created_at: Set(now),
        modified_at: Set(now),
        config_sync_token: Set(util::new_sync_token()),
        force_pro: Set(false),
        ..Default::default()
    }
    .insert(db)
    .await
    .unwrap()
}

fn content(text: &str) -> ConfigInput {
    ConfigInput { content: Some(text.into()), ..Default::default() }
}

async fn exercise(url: &str) {
    let db = db::connect(url).await.unwrap();
    db::migrate(&db).await.unwrap();
    let owner = add_user(&db).await;
    let other = add_user(&db).await;
    let c = configs::create(&db, owner.id, content("a: |+\n  x  \n\n")).await.unwrap();
    assert_eq!(c.content, "a: |+\n  x  \n\n", "{url}");
    let rev = c.modified_at;

    // A version-only change is saved under the same revision, and still matches it
    let version = ConfigInput { last_used_with_version: Some(Some("1.2.3".into())), ..Default::default() };
    let same = configs::update(&db, owner.id, c.id, version, Some(rev)).await.unwrap();
    assert_eq!((same.modified_at, same.last_used_with_version.as_deref()), (rev, Some("1.2.3")), "{url}");

    let first = configs::update(&db, owner.id, c.id, content("first"), Some(rev)).await.unwrap();
    assert_ne!(first.modified_at, rev, "{url}");
    let stale = configs::update(&db, owner.id, c.id, content("stale"), Some(rev)).await;
    assert!(matches!(stale, Err(CoreError::RevisionChanged)), "{url}: {stale:?}");
    let other_owner = configs::update(&db, other.id, c.id, content("x"), Some(first.modified_at)).await;
    assert!(matches!(other_owner, Err(CoreError::NotFound)), "{url}: {other_owner:?}");

    // Racing writers holding one revision: exactly one wins
    let rev = first.modified_at;
    let writers = (0..6).map(|n| {
        let db = db.clone();
        tokio::spawn(async move { configs::update(&db, owner.id, c.id, content(&format!("w{n}")), Some(rev)).await })
    });
    let results: Vec<_> = futures::future::join_all(writers).await.into_iter().map(Result::unwrap).collect();
    let won: Vec<_> = results.iter().filter_map(|r| r.as_ref().ok()).collect();
    assert_eq!(won.len(), 1, "{url}: {results:?}");
    assert!(results.iter().all(|r| matches!(r, Ok(_) | Err(CoreError::RevisionChanged))), "{url}: {results:?}");
    assert_eq!(configs::get(&db, owner.id, c.id).await.unwrap().content, won[0].content, "{url}");

    // Racing setting changes to different keys all land, each re-applied over the others
    configs::update(&db, owner.id, c.id, content("kept: 1\n"), None).await.unwrap();
    let writers = (0..6).map(|n| {
        let db = db.clone();
        let set = Change::Set(vec![Segment::Key("racers".into()), Segment::Key(format!("r{n}"))], n.into());
        tokio::spawn(async move { configs::apply_changes(&db, owner.id, c.id, &[set], None).await })
    });
    for result in futures::future::join_all(writers).await {
        result.unwrap().unwrap_or_else(|e| panic!("{url}: {e:?}"));
    }
    let doc = parse_document(&configs::get(&db, owner.id, c.id).await.unwrap().content).unwrap();
    assert_eq!((doc["kept"].as_i64(), doc["racers"].as_object().map(|r| r.len())), (Some(1), Some(6)), "{url}");
    let set = [Change::Set(vec![Segment::Key("x".into())], 1.into())];
    let other_owner = configs::apply_changes(&db, other.id, c.id, &set, None).await;
    assert!(matches!(other_owner, Err(CoreError::NotFound)), "{url}: {other_owner:?}");
}

#[tokio::test]
async fn conditional_writes_on_sqlite() {
    exercise("sqlite::memory:").await;
}

#[tokio::test]
async fn conditional_writes_on_other_dialects() {
    let Ok(urls) = std::env::var("TABBY_TEST_ADMIN_DATABASES") else { return };
    for url in urls.split(',').map(str::trim).filter(|u| !u.is_empty()) {
        exercise(url).await;
    }
}
