//! SFTP against OpenSSH's internal-sftp.

mod common;

use common::*;
use tabby_ssh::SshManager;
use tabby_ssh::client::SftpEvent;
use tabby_ssh::sftp::{TYPE_DIRECTORY, TYPE_FILE, TYPE_SYMLINK};

const READ: u32 = 1;
const WRITE: u32 = 2;
const APPEND: u32 = 4;
const CREATE: u32 = 8;
const TRUNCATE: u32 = 0x10;
const EXCLUDE: u32 = 0x20;

#[tokio::test]
async fn sftp_operations() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let (on_event, mut sftp_events) = sink::<SftpEvent>();
    let sftp = m.sftp_start(ch, None, on_event).await.unwrap();

    let root = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(root.path()).unwrap();
    let base = base.to_str().unwrap();
    let p = |name: &str| format!("{base}/{name}");

    // realpath
    assert_eq!(m.sftp_realpath(sftp, &format!("{base}/./.")).await.unwrap(), base);

    // mkdir / stat
    m.sftp_mkdir(sftp, &p("dir")).await.unwrap();
    let st = m.sftp_stat(sftp, &p("dir")).await.unwrap();
    assert_eq!(st.file_type, TYPE_DIRECTORY);
    assert!(m.sftp_mkdir(sftp, &p("dir")).await.is_err());

    // open/write/read 1 MiB
    let data: Vec<u8> = (0..(1u32 << 20)).map(|i| (i * 31 % 251) as u8).collect();
    let f = m
        .sftp_open(sftp, &p("dir/file"), WRITE | CREATE | TRUNCATE, None)
        .await
        .unwrap();
    for chunk in data.chunks(100_000) {
        m.sftp_file_write(f, chunk).await.unwrap();
    }
    m.sftp_file_flush(f).await.unwrap();
    m.sftp_file_close(f).await.unwrap();
    assert!(m.sftp_file_read(f, 10, None).await.is_err(), "closed handle");
    assert_eq!(std::fs::read(p("dir/file")).unwrap(), data);

    let f = m.sftp_open(sftp, &p("dir/file"), READ, None).await.unwrap();
    let mut back = Vec::new();
    loop {
        let chunk = m.sftp_file_read(f, 70_000, None).await.unwrap();
        if chunk.is_empty() {
            break;
        }
        assert!(chunk.len() <= 70_000);
        back.extend(chunk);
    }
    m.sftp_file_close(f).await.unwrap();
    assert_eq!(back, data);

    // A huge requested length (IPC input) is clamped, not allocated up front
    let f = m.sftp_open(sftp, &p("dir/file"), READ, None).await.unwrap();
    let chunk = m.sftp_file_read(f, usize::MAX / 2, None).await.unwrap();
    assert!(!chunk.is_empty() && chunk.len() <= tabby_ssh::sftp::MAX_READ_LEN);
    m.sftp_file_close(f).await.unwrap();

    // append
    let f = m.sftp_open(sftp, &p("dir/file"), WRITE | APPEND, None).await.unwrap();
    m.sftp_file_write(f, b"tail").await.unwrap();
    m.sftp_file_close(f).await.unwrap();
    assert!(std::fs::read(p("dir/file")).unwrap().ends_with(b"tail"));

    // exclusive create of an existing file fails, opening a missing file fails
    assert!(
        m.sftp_open(sftp, &p("dir/file"), WRITE | CREATE | EXCLUDE, None)
            .await
            .is_err()
    );
    assert!(m.sftp_open(sftp, &p("missing"), READ, None).await.is_err());

    // permissions given to open apply to the file it creates; setuid is never sent
    let f = m
        .sftp_open(sftp, &p("private"), WRITE | CREATE | EXCLUDE, Some(0o100600))
        .await
        .unwrap();
    m.sftp_file_close(f).await.unwrap();
    let f = m
        .sftp_open(sftp, &p("script"), WRITE | CREATE | EXCLUDE, Some(0o4700))
        .await
        .unwrap();
    m.sftp_file_close(f).await.unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |name: &str| std::fs::metadata(p(name)).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode("private"), 0o600);
        assert_eq!(mode("script"), 0o700);
    }
    std::fs::remove_file(p("private")).unwrap();
    std::fs::remove_file(p("script")).unwrap();

    // stat metadata
    std::fs::write(p("small"), b"12345").unwrap();
    let st = m.sftp_stat(sftp, &p("small")).await.unwrap();
    assert_eq!(st.file_type, TYPE_FILE);
    assert_eq!(st.size, 5);
    let fs_meta = std::fs::metadata(p("small")).unwrap();
    use std::os::unix::fs::MetadataExt;
    assert_eq!(st.uid, Some(fs_meta.uid()));
    assert_eq!(st.mtime, Some(fs_meta.mtime() as u32));
    assert_eq!(st.permissions, Some(fs_meta.mode()));

    // chmod
    m.sftp_chmod(sftp, &p("small"), 0o640).await.unwrap();
    assert_eq!(
        m.sftp_stat(sftp, &p("small")).await.unwrap().permissions.unwrap() & 0o7777,
        0o640
    );

    // symlink(target, link) / readlink / lstat vs stat
    m.sftp_symlink(sftp, &p("small"), &p("link")).await.unwrap();
    assert_eq!(
        std::fs::read_link(p("link")).unwrap().to_str().unwrap(),
        p("small"),
        "symlink argument order"
    );
    assert_eq!(m.sftp_readlink(sftp, &p("link")).await.unwrap(), p("small"));
    assert_eq!(m.sftp_lstat(sftp, &p("link")).await.unwrap().file_type, TYPE_SYMLINK);
    assert_eq!(m.sftp_stat(sftp, &p("link")).await.unwrap().file_type, TYPE_FILE);

    // read_dir
    let mut names: Vec<_> = m
        .sftp_read_dir(sftp, base)
        .await
        .unwrap()
        .into_iter()
        .map(|e| (e.name, e.metadata.file_type))
        .collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            ("dir".to_string(), TYPE_DIRECTORY),
            ("link".to_string(), TYPE_SYMLINK),
            ("small".to_string(), TYPE_FILE),
        ]
    );

    // rename / unlink / rmdir
    m.sftp_rename(sftp, &p("small"), &p("renamed")).await.unwrap();
    assert!(std::path::Path::new(&p("renamed")).exists());
    assert!(m.sftp_stat(sftp, &p("small")).await.is_err());
    m.sftp_unlink(sftp, &p("link")).await.unwrap();
    m.sftp_unlink(sftp, &p("renamed")).await.unwrap();
    assert!(m.sftp_rmdir(sftp, &p("dir")).await.is_err(), "not empty");
    m.sftp_unlink(sftp, &p("dir/file")).await.unwrap();
    m.sftp_rmdir(sftp, &p("dir")).await.unwrap();
    assert!(m.sftp_read_dir(sftp, base).await.unwrap().is_empty());

    // closing the session emits closed and invalidates the id
    m.sftp_close(sftp).await.unwrap();
    assert!(matches!(recv(&mut sftp_events).await, SftpEvent::Closed));
    assert!(m.sftp_stat(sftp, base).await.is_err());
}

/// Pipelined reads of a file bigger than the read-ahead, from an offset, and a close with reads
/// still in flight.
#[tokio::test]
async fn sftp_offsets_and_cancelled_reads() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let (on_event, _sftp_events) = sink::<SftpEvent>();
    let sftp = m.sftp_start(ch, None, on_event).await.unwrap();
    let root = tempfile::tempdir().unwrap();
    let path = std::fs::canonicalize(root.path()).unwrap().join("big");
    let remote = path.to_str().unwrap();
    let data: Vec<u8> = (0..(24u32 << 20)).map(|i| (i * 31 % 251) as u8).collect();
    std::fs::write(&path, &data).unwrap();

    let f = m.sftp_open(sftp, remote, READ, None).await.unwrap();
    let head = m.sftp_file_read(f, 1 << 20, None).await.unwrap();
    assert_eq!(head, data[..1 << 20]);
    // Resume as a download would: from an offset, then sequentially to the end.
    let offset = 13_000_017;
    let mut back = m.sftp_file_read(f, 300_000, Some(offset)).await.unwrap();
    loop {
        let chunk = m.sftp_file_read(f, 256 * 1024, None).await.unwrap();
        if chunk.is_empty() {
            break;
        }
        back.extend(chunk);
    }
    assert!(back == data[offset as usize..], "data after the offset differs");
    assert!(m.sftp_file_read(f, 10, Some(data.len() as u64 + 5)).await.unwrap().is_empty());
    m.sftp_file_close(f).await.unwrap();

    // Closed with read-ahead outstanding; the session carries on.
    let f = m.sftp_open(sftp, remote, READ, None).await.unwrap();
    m.sftp_file_read(f, 1000, None).await.unwrap();
    m.sftp_file_close(f).await.unwrap();
    let f = m.sftp_open(sftp, remote, READ, None).await.unwrap();
    assert_eq!(m.sftp_file_read(f, 5000, Some(77)).await.unwrap(), data[77..5077]);
    m.sftp_file_close(f).await.unwrap();
}

#[tokio::test]
async fn sftp_closed_on_disconnect() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let (on_event, mut sftp_events) = sink::<SftpEvent>();
    let sftp = m.sftp_start(ch, None, on_event).await.unwrap();
    let f = m.sftp_open(sftp, "/etc/hostname", READ, None).await;
    m.disconnect(id).await.unwrap();
    assert!(matches!(recv(&mut sftp_events).await, SftpEvent::Closed));
    if let Ok(f) = f {
        assert!(m.sftp_file_read(f, 10, None).await.is_err());
    }
}

/// SFTP upload/download speed through `SshManager` against a local sshd, next to `scp` with the
/// same server (docs/migration/sweeps/perf.md):
/// `cargo test --release -p tabby-ssh --test sftp -- --ignored --nocapture sftp_throughput`
#[tokio::test]
#[ignore]
async fn sftp_throughput() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let (on_event, _sftp_events) = sink::<SftpEvent>();
    let sftp = m.sftp_start(ch, None, on_event).await.unwrap();
    let root = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(root.path()).unwrap();
    let remote = format!("{}/big", base.to_str().unwrap());
    const SIZE: usize = 128 << 20;
    // Same chunk size as tabby-ssh's SFTP transfers (src/session/sftp.ts)
    const CHUNK: usize = 256 * 1024;
    let data: Vec<u8> = (0..SIZE).map(|i| (i * 31 % 251) as u8).collect();
    let mb = SIZE as f64 / 1048576.0;

    let start = std::time::Instant::now();
    let f = m.sftp_open(sftp, &remote, WRITE | CREATE | TRUNCATE, None).await.unwrap();
    for chunk in data.chunks(CHUNK) {
        m.sftp_file_write(f, chunk).await.unwrap();
    }
    m.sftp_file_close(f).await.unwrap();
    let up = start.elapsed().as_secs_f64();

    let start = std::time::Instant::now();
    let f = m.sftp_open(sftp, &remote, READ, None).await.unwrap();
    let mut total = 0;
    loop {
        let chunk = m.sftp_file_read(f, CHUNK, None).await.unwrap();
        if chunk.is_empty() {
            break;
        }
        total += chunk.len();
    }
    m.sftp_file_close(f).await.unwrap();
    let down = start.elapsed().as_secs_f64();
    assert_eq!(total, SIZE);

    let local = base.join("local");
    let port = sshd.port.to_string();
    let key = sshd.path("id_ed25519").to_str().unwrap().to_string();
    let scp = |from: String, to: String| {
        let start = std::time::Instant::now();
        let ok = std::process::Command::new("scp")
            .args([
                "-q", "-P", &port, "-i", &key, "-o", "StrictHostKeyChecking=no",
                "-o", "UserKnownHostsFile=/dev/null", &from, &to,
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        ok.then(|| start.elapsed().as_secs_f64())
    };
    let scp_down = scp(format!("{}@127.0.0.1:{remote}", sshd.user), local.to_str().unwrap().into());
    let scp_up = scp(local.to_str().unwrap().into(), format!("{}@127.0.0.1:{remote}.2", sshd.user));
    let rate = |s: Option<f64>| s.map(|s| format!("{:.0} MB/s", mb / s)).unwrap_or("n/a".into());
    println!(
        "SFTP {mb} MB in {} KB chunks: upload {:.0} MB/s, download {:.0} MB/s; scp: upload {}, download {}",
        CHUNK / 1024,
        mb / up,
        mb / down,
        rate(scp_up),
        rate(scp_down)
    );
}

#[tokio::test]
async fn sftp_through_a_server_command() {
    require_sshd!();
    let Some(server) = [
        "/usr/lib/openssh/sftp-server",
        "/usr/libexec/openssh/sftp-server",
        "/usr/libexec/sftp-server",
        "/usr/lib/ssh/sftp-server",
    ]
    .into_iter()
    .find(|p| std::path::Path::new(p).exists()) else {
        eprintln!("skipped: no sftp-server binary");
        return;
    };
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let (on_event, _sftp_events) = sink::<SftpEvent>();
    let sftp = m.sftp_start(ch, Some(server), on_event).await.unwrap();
    assert_eq!(m.sftp_stat(sftp, "/").await.unwrap().file_type, TYPE_DIRECTORY);

    let ch = m.open_session_channel(id).await.unwrap();
    let (on_event, _sftp_events) = sink::<SftpEvent>();
    let started = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        m.sftp_start(ch, Some("/nonexistent/sftp-server"), on_event),
    )
    .await
    .expect("sftp_start hung on a missing server");
    assert!(started.is_err());
}
