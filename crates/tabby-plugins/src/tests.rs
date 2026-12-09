use super::*;
use crate::integrity::Expected;
use std::collections::HashMap;
use std::io::Write;
use std::sync::Arc;
use tauri::http::{Method, Request, StatusCode, Uri};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Builds a `.tgz`. Paths are written into the header verbatim, so fixtures can contain the
/// unsafe paths a malicious tarball would. `None` data makes a symlink to `/etc/passwd`.
fn tgz(entries: &[(&str, Option<&[u8]>)]) -> Vec<u8> {
    let mut builder = tar::Builder::new(Vec::new());
    for (path, data) in entries {
        let mut header = tar::Header::new_gnu();
        let name = &mut header.as_gnu_mut().unwrap().name;
        name[..path.len()].copy_from_slice(path.as_bytes());
        header.set_mode(0o644);
        match data {
            Some(data) => {
                header.set_entry_type(tar::EntryType::Regular);
                header.set_size(data.len() as u64);
                header.set_cksum();
                builder.append(&header, *data).unwrap();
            }
            None => {
                header.set_entry_type(tar::EntryType::Symlink);
                header.set_link_name("/etc/passwd").unwrap();
                header.set_size(0);
                header.set_cksum();
                builder.append(&header, std::io::empty()).unwrap();
            }
        }
    }
    let tar = builder.into_inner().unwrap();
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gz.write_all(&tar).unwrap();
    gz.finish().unwrap()
}

fn package_json(name: &str, version: &str, deps: &[&str]) -> Vec<u8> {
    let deps: serde_json::Map<String, serde_json::Value> =
        deps.iter().map(|d| (d.to_string(), serde_json::Value::String("^1".into()))).collect();
    serde_json::to_vec(&serde_json::json!({
        "name": name,
        "version": version,
        "description": "A test plugin",
        "author": { "name": "Tester" },
        "keywords": ["tabby-plugin"],
        "main": "dist/index.js",
        "dependencies": deps,
    }))
    .unwrap()
}

/// A well-formed plugin with one bundled dependency and one host-provided one.
fn good_plugin(version: &str) -> Vec<u8> {
    let pkg = package_json("tabby-test-plugin", version, &["left-pad", "rxjs"]);
    tgz(&[
        ("package/package.json", Some(&pkg)),
        ("package/dist/index.js", Some(b"export default {}")),
        ("package/node_modules/left-pad/package.json", Some(br#"{"name":"left-pad","version":"1.0.0"}"#)),
    ])
}

fn store() -> (tempfile::TempDir, PluginStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = PluginStore::new(dir.path().join("plugins"));
    (dir, store)
}

fn leftovers(store: &PluginStore) -> Vec<String> {
    std::fs::read_dir(store.modules_dir())
        .map(|d| {
            d.filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.starts_with('.'))
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn names() {
    assert!(validate_package_name("tabby-foo").is_ok());
    assert!(validate_package_name("terminus-foo.bar_baz-1").is_ok());
    for bad in ["foo", "tabby-", "tabby-../x", "tabby-a/b", "@scope/tabby-x", "tabby-.hidden", "tabby-a b", "tabby-ä"] {
        assert!(validate_package_name(bad).is_err(), "{bad} should be rejected");
    }
    assert!(is_host_provided("tabby-core"));
    assert!(is_host_provided("@angular/core"));
    assert!(is_host_provided("rxjs"));
    assert!(!is_host_provided("rxjs-compat"));
    assert!(!is_host_provided("left-pad"));
    assert!(is_blacklisted("tabby-fig"));
    assert!(!is_blacklisted("tabby-docker"));
}

#[tokio::test]
async fn blacklisted_install_is_refused_before_any_request() {
    // The registry points at a closed port: refusing must not need the network.
    let tmp = tempfile::tempdir().unwrap();
    let store = test_store(tmp.path(), 1);
    let err = store.install("tabby-fig", "1.0.0").await.unwrap_err();
    assert!(err.to_string().contains("disallowed"), "{err}");
}

#[test]
fn integrity_parsing() {
    let data = b"hello";
    let sri = Expected::sri_of(data);
    Expected::from_sri(&sri).unwrap().verify(data).unwrap();
    assert!(Expected::from_sri(&sri).unwrap().verify(b"other").is_err());
    // The strongest algorithm decides: a wrong sha512 fails even when sha1 matches.
    let sha1 = "sha1-qvTGHdzF6KLavt4PO0gs2a6pQ00=";
    Expected::from_sri(sha1).unwrap().verify(data).unwrap();
    let wrong512 = Expected::sri_of(b"nope");
    assert!(Expected::from_sri(&format!("{sha1} {wrong512}")).unwrap().verify(data).is_err());
    // Multiple hashes of the same algorithm: any may match.
    Expected::from_sri(&format!("{wrong512} {sri}")).unwrap().verify(data).unwrap();
    Expected::from_shasum("aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d").unwrap().verify(data).unwrap();
    assert!(Expected::from_shasum("xyz").is_err());
    assert!(Expected::from_sri("md5-abc").is_err());
    assert!(Expected::from_dist(None, None).is_err());
}

#[test]
fn install_list_upgrade_uninstall() {
    let (_tmp, store) = store();
    let v1 = good_plugin("1.0.0");
    let result = store.install_tarball(&v1, &Expected::from_sri(&Expected::sri_of(&v1)).unwrap(), "tabby-test-plugin", "1.0.0").unwrap();
    assert_eq!(result.version, "1.0.0");
    assert_eq!(result.warnings.len(), 1, "{:?}", result.warnings);
    assert!(result.warnings[0].contains("rxjs"));
    let installed = store.modules_dir().join("tabby-test-plugin");
    assert_eq!(std::fs::read(installed.join("dist/index.js")).unwrap(), b"export default {}");
    assert!(installed.join("node_modules/left-pad/package.json").is_file());

    let list = store.list_installed().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].name, "test-plugin");
    assert_eq!(list[0].package_name, "tabby-test-plugin");
    assert_eq!(list[0].author, "Tester");
    assert!(!list[0].is_legacy);

    let v2 = good_plugin("1.1.0");
    store.install_tarball(&v2, &Expected::from_sri(&Expected::sri_of(&v2)).unwrap(), "tabby-test-plugin", "1.1.0").unwrap();
    assert_eq!(store.list_installed().unwrap()[0].version, "1.1.0");
    assert!(leftovers(&store).is_empty(), "{:?}", leftovers(&store));

    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(store.uninstall("tabby-test-plugin")).unwrap();
    assert!(store.list_installed().unwrap().is_empty());
    assert_eq!(rt.block_on(store.uninstall("tabby-test-plugin")).unwrap_err().kind(), "notFound");
    assert_eq!(rt.block_on(store.uninstall("../etc")).unwrap_err().kind(), "invalidArgument");
}

#[test]
fn tampered_tarball_is_rejected() {
    let (_tmp, store) = store();
    let good = good_plugin("1.0.0");
    let expected = Expected::from_sri(&Expected::sri_of(&good)).unwrap();
    let mut bad = good.clone();
    let last = bad.len() - 10;
    bad[last] ^= 0xff;
    let err = store.install_tarball(&bad, &expected, "tabby-test-plugin", "1.0.0").unwrap_err();
    assert_eq!(err.kind(), "integrity");
    assert!(!store.modules_dir().join("tabby-test-plugin").exists());
}

#[test]
fn unbundled_dependencies_are_rejected() {
    let (_tmp, store) = store();
    let pkg = package_json("tabby-test-plugin", "1.0.0", &["left-pad", "lodash", "tabby-core"]);
    let tarball = tgz(&[
        ("package/package.json", Some(&pkg)),
        ("package/node_modules/left-pad/package.json", Some(b"{}")),
    ]);
    let err = store
        .install_tarball(&tarball, &Expected::from_sri(&Expected::sri_of(&tarball)).unwrap(), "tabby-test-plugin", "1.0.0")
        .unwrap_err();
    assert_eq!(err.kind(), "unbundledDependencies");
    assert!(err.to_string().contains("lodash"));
    assert!(!err.to_string().contains("left-pad"));
    assert!(!store.modules_dir().join("tabby-test-plugin").exists());
    assert!(leftovers(&store).is_empty());
}

#[test]
fn manifest_mismatch_is_rejected() {
    let (_tmp, store) = store();
    let pkg = package_json("tabby-other", "1.0.0", &[]);
    let tarball = tgz(&[("package/package.json", Some(&pkg))]);
    let expected = Expected::from_sri(&Expected::sri_of(&tarball)).unwrap();
    assert_eq!(store.install_tarball(&tarball, &expected, "tabby-test-plugin", "1.0.0").unwrap_err().kind(), "invalidPackage");
    let pkg = package_json("tabby-test-plugin", "2.0.0", &[]);
    let tarball = tgz(&[("package/package.json", Some(&pkg))]);
    let expected = Expected::from_sri(&Expected::sri_of(&tarball)).unwrap();
    assert_eq!(store.install_tarball(&tarball, &expected, "tabby-test-plugin", "1.0.0").unwrap_err().kind(), "invalidPackage");
}

#[test]
fn tarball_path_traversal_is_rejected() {
    let (tmp, store) = store();
    let pkg = package_json("tabby-test-plugin", "1.0.0", &[]);
    for evil in ["package/../../../evil.txt", "/abs/evil.txt", "package/a/../../evil.txt"] {
        let tarball = tgz(&[("package/package.json", Some(&pkg)), (evil, Some(b"pwned"))]);
        let expected = Expected::from_sri(&Expected::sri_of(&tarball)).unwrap();
        let err = store.install_tarball(&tarball, &expected, "tabby-test-plugin", "1.0.0").unwrap_err();
        assert_eq!(err.kind(), "invalidPackage", "{evil}");
        assert!(!tmp.path().join("evil.txt").exists());
        assert!(!store.plugins_dir().join("evil.txt").exists());
        assert!(leftovers(&store).is_empty());
    }
}

#[test]
fn tarball_links_are_skipped() {
    let (_tmp, store) = store();
    let pkg = package_json("tabby-test-plugin", "1.0.0", &[]);
    let tarball = tgz(&[("package/package.json", Some(&pkg)), ("package/passwd", None)]);
    let expected = Expected::from_sri(&Expected::sri_of(&tarball)).unwrap();
    store.install_tarball(&tarball, &expected, "tabby-test-plugin", "1.0.0").unwrap();
    let link = store.modules_dir().join("tabby-test-plugin/passwd");
    assert!(std::fs::symlink_metadata(link).is_err());
}

#[test]
fn sanitize_paths() {
    use std::path::Path;
    assert_eq!(extract::sanitize_entry_path(Path::new("package")).unwrap(), None);
    assert_eq!(extract::sanitize_entry_path(Path::new("package/a/./b")).unwrap(), Some("a/b".into()));
    assert_eq!(extract::sanitize_entry_path(Path::new("other-root/x")).unwrap(), Some("x".into()));
    assert!(extract::sanitize_entry_path(Path::new("package/..")).is_err());
    assert!(extract::sanitize_entry_path(Path::new("package/a\\..\\b")).is_err());
    assert!(extract::sanitize_entry_path(Path::new("package/c:x")).is_err());
}

/// A loopback HTTP/1.1 server answering GETs from a fixed table, standing in for the registry.
type Routes = HashMap<String, (String, Vec<u8>)>;

/// `routes` gets the server's port, so manifests can point at tarballs on the same server.
async fn mock_registry(routes: impl FnOnce(u16) -> Routes) -> (u16, Arc<std::sync::Mutex<Vec<String>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let routes = routes(port);
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let routes = Arc::new(routes);
    let seen2 = seen.clone();
    tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let routes = routes.clone();
            let seen = seen2.clone();
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if socket.read(&mut byte).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head);
                let target = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                seen.lock().unwrap().push(target.clone());
                let path = target.split('?').next().unwrap().to_string();
                let (status, ctype, body) = match routes.get(&path) {
                    Some((ctype, body)) => ("200 OK", ctype.clone(), body.clone()),
                    None => ("404 Not Found", "text/plain".into(), b"not found".to_vec()),
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: {ctype}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.write_all(&body).await;
            });
        }
    });
    (port, seen)
}

fn test_store(dir: &std::path::Path, port: u16) -> PluginStore {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    PluginStore::with_client(dir.join("plugins"), format!("http://127.0.0.1:{port}"), client)
}

#[tokio::test]
async fn install_through_registry() {
    let tarball = good_plugin("1.2.3");
    let (port, seen) = mock_registry(|port| {
        let tarball_url = format!("http://127.0.0.1:{port}/tarballs/tabby-test-plugin-1.2.3.tgz");
        let manifest = serde_json::json!({
            "name": "tabby-test-plugin",
            "version": "1.2.3",
            "dist": { "tarball": tarball_url, "integrity": Expected::sri_of(&tarball),
                      "shasum": "0000000000000000000000000000000000000000" }
        });
        // Same tarball, but the registry claims a different hash.
        let tampered = serde_json::json!({
            "name": "tabby-test-plugin",
            "version": "9.9.9",
            "dist": { "tarball": tarball_url, "integrity": Expected::sri_of(b"something else") }
        });
        let json = |v: serde_json::Value| ("application/json".to_string(), serde_json::to_vec(&v).unwrap());
        HashMap::from([
            ("/tarballs/tabby-test-plugin-1.2.3.tgz".to_string(), ("application/octet-stream".to_string(), tarball.clone())),
            ("/tabby-test-plugin/1.2.3".to_string(), json(manifest)),
            ("/tabby-test-plugin/9.9.9".to_string(), json(tampered)),
        ])
    })
    .await;
    let tmp = tempfile::tempdir().unwrap();
    let store = test_store(tmp.path(), port);

    let result = store.install("tabby-test-plugin", "1.2.3").await.unwrap();
    assert_eq!(result.version, "1.2.3");
    assert!(store.modules_dir().join("tabby-test-plugin/dist/index.js").is_file());
    let requests = seen.lock().unwrap().clone();
    assert_eq!(requests, ["/tabby-test-plugin/1.2.3", "/tarballs/tabby-test-plugin-1.2.3.tgz"]);

    assert_eq!(store.install("tabby-test-plugin", "9.9.9").await.unwrap_err().kind(), "integrity");
    assert_eq!(store.list_installed().unwrap()[0].version, "1.2.3", "a failed install keeps the old version");
    assert_eq!(store.install("tabby-test-plugin", "4.0.0").await.unwrap_err().kind(), "notFound");
    assert_eq!(store.install("tabby-test-plugin", "not-a-version").await.unwrap_err().kind(), "invalidArgument");
    assert_eq!(store.install("tabby-better-sidebar-miller", "1.0.0").await.unwrap_err().kind(), "invalidArgument");
    assert_eq!(store.install("lodash", "1.0.0").await.unwrap_err().kind(), "invalidArgument");
}

#[tokio::test]
async fn search_filters_and_merges() {
    let tabby = serde_json::json!({ "objects": [
        { "package": { "name": "tabby-foo", "version": "1.0.0", "description": "Foo", "keywords": ["tabby-plugin"],
                       "publisher": { "username": "eugenepankov" }, "maintainers": [{ "username": "eugene" }],
                       "links": { "homepage": "https://example.org" } }, "searchScore": 2.5 },
        { "package": { "name": "tabby-transition", "version": "1.0.0", "keywords": ["tabby-dummy-transition-plugin"] } },
        { "package": { "name": "tabby-better-sidebar-miller", "version": "1.0.0" } },
        { "package": { "name": "not-tabby", "version": "1.0.0" } },
    ]});
    let legacy = serde_json::json!({ "objects": [
        { "package": { "name": "terminus-foo", "version": "0.1.0" } },
        { "package": { "name": "terminus-bar", "version": "0.2.0" }, "score": { "final": 0.5 } },
    ]});
    // The mock ignores the query string, so both keyword searches get the same response.
    let body = serde_json::to_vec(&tabby).unwrap();
    let (p1, seen) =
        mock_registry(|_| HashMap::from([("/-/v1/search".to_string(), ("application/json".to_string(), body))])).await;
    let tmp = tempfile::tempdir().unwrap();
    let store = test_store(tmp.path(), p1);
    let tabby_only = store.search("foo").await.unwrap();
    // Both keyword searches hit the same canned response; the legacy prefix filter drops all.
    assert_eq!(tabby_only.len(), 1);
    let foo = &tabby_only[0];
    assert_eq!(foo.name, "foo");
    assert_eq!(foo.package_name, "tabby-foo");
    assert_eq!(foo.is_official, Some(true));
    assert_eq!(foo.author, "eugene");
    assert_eq!(foo.search_score, Some(2.5));
    assert_eq!(foo.homepage.as_deref(), Some("https://example.org"));
    let queries = seen.lock().unwrap().clone();
    assert!(queries.iter().any(|q| q.contains("text=keywords%3Atabby-plugin+foo") && q.contains("size=250")), "{queries:?}");
    assert!(queries.iter().any(|q| q.contains("text=keywords%3Aterminus-plugin+foo")), "{queries:?}");

    let merged = search::merge(vec![
        search::plugins_from_response(serde_json::from_value(tabby).unwrap(), PLUGIN_PREFIX),
        search::plugins_from_response(serde_json::from_value(legacy).unwrap(), LEGACY_PLUGIN_PREFIX),
    ]);
    let names: Vec<_> = merged.iter().map(|p| p.package_name.as_str()).collect();
    // tabby-foo wins over terminus-foo; terminus-bar stays; the rest is filtered out.
    assert_eq!(names, ["terminus-bar", "tabby-foo"]);
    assert!(merged[0].is_legacy);
    assert_eq!(merged[0].search_score, Some(0.5));
}

// ---- tabby-plugin:// scheme ----

fn scheme_fixture() -> (tempfile::TempDir, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let modules = tmp.path().join("plugins/node_modules");
    let pkg = modules.join("tabby-foo");
    std::fs::create_dir_all(pkg.join("dist/sub dir")).unwrap();
    std::fs::write(pkg.join("package.json"), b"{}").unwrap();
    std::fs::write(pkg.join("dist/index.mjs"), b"export {}").unwrap();
    std::fs::write(pkg.join("dist/style.css"), b"a{}").unwrap();
    std::fs::write(pkg.join("dist/sub dir/x.wasm"), b"\0asm").unwrap();
    std::fs::write(pkg.join("dist/icon.png"), b"png").unwrap();
    std::fs::write(tmp.path().join("secret.txt"), b"secret").unwrap();
    std::fs::write(tmp.path().join("plugins/node_modules/secret.txt"), b"secret").unwrap();
    std::fs::create_dir_all(modules.join("tabby-other")).unwrap();
    std::fs::write(modules.join("tabby-other/data.js"), b"other").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(tmp.path().join("secret.txt"), pkg.join("dist/link.js")).unwrap();
    (tmp, modules)
}

fn status_of(modules: &std::path::Path, uri: &str) -> Result<std::path::PathBuf, StatusCode> {
    scheme::resolve(modules, &uri.parse::<Uri>().unwrap())
}

#[test]
fn scheme_resolves_all_url_forms() {
    let (_tmp, modules) = scheme_fixture();
    for uri in [
        "tabby-plugin://tabby-foo/dist/index.mjs",
        "tabby-plugin://localhost/tabby-foo/dist/index.mjs",
        "http://tabby-plugin.localhost/tabby-foo/dist/index.mjs",
        "tabby-plugin://tabby-foo/dist/index.mjs?v=1",
        "tabby-plugin://tabby-foo/dist//index.mjs",
    ] {
        let path = status_of(&modules, uri).unwrap_or_else(|s| panic!("{uri}: {s}"));
        assert!(path.ends_with("tabby-foo/dist/index.mjs"), "{uri}");
    }
    assert!(status_of(&modules, "tabby-plugin://tabby-foo/dist/sub%20dir/x.wasm").is_ok());
}

#[test]
fn scheme_blocks_traversal() {
    let (_tmp, modules) = scheme_fixture();
    let forbidden_or_missing = [
        "tabby-plugin://tabby-foo/../secret.txt",
        "tabby-plugin://tabby-foo/dist/../../secret.txt",
        "tabby-plugin://tabby-foo/%2e%2e/secret.txt",
        "tabby-plugin://tabby-foo/%2E%2E/%2E%2E/secret.txt",
        "tabby-plugin://tabby-foo/..%2fsecret.txt",
        "tabby-plugin://tabby-foo/..%5csecret.txt",
        "tabby-plugin://tabby-foo/%2fetc%2fpasswd",
        "tabby-plugin://tabby-foo/C:%5cWindows",
        "tabby-plugin://tabby-foo/dist/index.mjs%00.png",
        "tabby-plugin://localhost/../secret.txt",
        "tabby-plugin://localhost/%2e%2e/secret.txt",
        "http://tabby-plugin.localhost/tabby-foo/..%2f..%2fsecret.txt",
        "tabby-plugin://localhost/tabby-foo/../tabby-other/data.js",
        "tabby-plugin://secret.txt/x",
        "tabby-plugin://localhost/node_modules/x",
        "tabby-plugin://lodash/index.js",
    ];
    for uri in forbidden_or_missing {
        let result = status_of(&modules, uri);
        assert!(
            matches!(result, Err(StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::BAD_REQUEST)),
            "{uri} resolved to {result:?}"
        );
    }
    // Specific statuses for the clear-cut cases.
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-foo/../secret.txt"), Err(StatusCode::FORBIDDEN));
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-foo/%2e%2e/secret.txt"), Err(StatusCode::FORBIDDEN));
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-foo/..%2fsecret.txt"), Err(StatusCode::FORBIDDEN));
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-foo/missing.js"), Err(StatusCode::NOT_FOUND));
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-foo/dist"), Err(StatusCode::NOT_FOUND));
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-foo/"), Err(StatusCode::NOT_FOUND));
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-missing/x.js"), Err(StatusCode::NOT_FOUND));
    // A symlink inside the package pointing outside of it.
    #[cfg(unix)]
    assert_eq!(status_of(&modules, "tabby-plugin://tabby-foo/dist/link.js"), Err(StatusCode::FORBIDDEN));
}

#[test]
fn scheme_responses() {
    let (_tmp, modules) = scheme_fixture();
    let get = |uri: &str, method: Method| {
        let request = Request::builder().method(method).uri(uri).body(Vec::new()).unwrap();
        scheme::respond(&modules, &request)
    };
    let r = get("tabby-plugin://tabby-foo/dist/index.mjs", Method::GET);
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "text/javascript; charset=utf-8");
    assert_eq!(r.headers()["access-control-allow-origin"], "*");
    assert_eq!(r.headers()["x-content-type-options"], "nosniff");
    assert_eq!(r.body(), b"export {}");

    let types = [
        ("dist/style.css", "text/css; charset=utf-8"),
        ("package.json", "application/json; charset=utf-8"),
        ("dist/sub%20dir/x.wasm", "application/wasm"),
        ("dist/icon.png", "image/png"),
    ];
    for (path, ctype) in types {
        let r = get(&format!("tabby-plugin://tabby-foo/{path}"), Method::GET);
        assert_eq!(r.headers()["content-type"], ctype, "{path}");
    }

    let head = get("tabby-plugin://tabby-foo/dist/index.mjs", Method::HEAD);
    assert_eq!(head.status(), StatusCode::OK);
    assert!(head.body().is_empty());
    assert_eq!(head.headers()["content-length"], "9");

    assert_eq!(get("tabby-plugin://tabby-foo/dist/index.mjs", Method::POST).status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(get("tabby-plugin://tabby-foo/dist/index.mjs", Method::OPTIONS).status(), StatusCode::NO_CONTENT);
    let denied = get("tabby-plugin://tabby-foo/%2e%2e/%2e%2e/secret.txt", Method::GET);
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_ne!(denied.body(), b"secret");
}

#[test]
fn errors_serialize_as_kind_and_message() {
    let err = PluginError::Integrity("sha512 mismatch".into());
    assert_eq!(
        serde_json::to_value(&err).unwrap(),
        serde_json::json!({"kind": "integrity", "message": "integrity check failed: sha512 mismatch"})
    );
}
