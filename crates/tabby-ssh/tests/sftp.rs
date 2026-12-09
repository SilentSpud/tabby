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
    let sftp = m.sftp_start(ch, on_event).await.unwrap();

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
        .sftp_open(sftp, &p("dir/file"), WRITE | CREATE | TRUNCATE)
        .await
        .unwrap();
    for chunk in data.chunks(100_000) {
        m.sftp_file_write(f, chunk).await.unwrap();
    }
    m.sftp_file_flush(f).await.unwrap();
    m.sftp_file_close(f).await.unwrap();
    assert!(m.sftp_file_read(f, 10).await.is_err(), "closed handle");
    assert_eq!(std::fs::read(p("dir/file")).unwrap(), data);

    let f = m.sftp_open(sftp, &p("dir/file"), READ).await.unwrap();
    let mut back = Vec::new();
    loop {
        let chunk = m.sftp_file_read(f, 70_000).await.unwrap();
        if chunk.is_empty() {
            break;
        }
        assert!(chunk.len() <= 70_000);
        back.extend(chunk);
    }
    m.sftp_file_close(f).await.unwrap();
    assert_eq!(back, data);

    // A huge requested length (IPC input) is clamped, not allocated up front
    let f = m.sftp_open(sftp, &p("dir/file"), READ).await.unwrap();
    let chunk = m.sftp_file_read(f, usize::MAX / 2).await.unwrap();
    assert!(!chunk.is_empty() && chunk.len() <= tabby_ssh::sftp::MAX_READ_LEN);
    m.sftp_file_close(f).await.unwrap();

    // append
    let f = m.sftp_open(sftp, &p("dir/file"), WRITE | APPEND).await.unwrap();
    m.sftp_file_write(f, b"tail").await.unwrap();
    m.sftp_file_close(f).await.unwrap();
    assert!(std::fs::read(p("dir/file")).unwrap().ends_with(b"tail"));

    // exclusive create of an existing file fails, opening a missing file fails
    assert!(
        m.sftp_open(sftp, &p("dir/file"), WRITE | CREATE | EXCLUDE)
            .await
            .is_err()
    );
    assert!(m.sftp_open(sftp, &p("missing"), READ).await.is_err());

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

#[tokio::test]
async fn sftp_closed_on_disconnect() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let (on_event, mut sftp_events) = sink::<SftpEvent>();
    let sftp = m.sftp_start(ch, on_event).await.unwrap();
    let f = m.sftp_open(sftp, "/etc/hostname", READ).await;
    m.disconnect(id).await.unwrap();
    assert!(matches!(recv(&mut sftp_events).await, SftpEvent::Closed));
    if let Ok(f) = f {
        assert!(m.sftp_file_read(f, 10).await.is_err());
    }
}
