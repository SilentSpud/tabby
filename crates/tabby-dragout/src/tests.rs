use super::*;

#[test]
fn validates_paths() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.txt");
    std::fs::write(&file, b"x").unwrap();
    let ok = validate_paths(&[file.to_string_lossy().into_owned(), dir.path().to_string_lossy().into_owned()]).unwrap();
    assert_eq!(ok.len(), 2);

    assert_eq!(validate_paths(&[]).unwrap_err().kind(), "invalidArgument");
    assert_eq!(validate_paths(&["relative/a.txt".into()]).unwrap_err().kind(), "invalidArgument");
    let missing = dir.path().join("missing.txt").to_string_lossy().into_owned();
    assert_eq!(validate_paths(&[missing]).unwrap_err().kind(), "notFound");
}

#[test]
fn icons() {
    let default = decode_icon(None).unwrap();
    assert_eq!(&default[..8], b"\x89PNG\r\n\x1a\n");
    let custom = decode_icon(Some("data:image/png;base64,iVBORw0KGgo=")).unwrap();
    assert_eq!(&custom[..4], b"\x89PNG");
    assert_eq!(decode_icon(Some("data:image/jpeg;base64,AAAA")).unwrap_err().kind(), "invalidArgument");
    assert_eq!(decode_icon(Some("data:image/png;base64,!!!")).unwrap_err().kind(), "invalidArgument");
}

#[test]
fn json_shapes() {
    assert_eq!(serde_json::to_string(&DragOutResult { result: DragOutcome::Dropped }).unwrap(), r#"{"result":"dropped"}"#);
    let mode: DragMode = serde_json::from_str(r#""move""#).unwrap();
    assert_eq!(mode, DragMode::Move);
    assert_eq!(
        serde_json::to_value(DragOutError::NotFound("x".into())).unwrap(),
        serde_json::json!({"kind": "notFound", "message": "x"})
    );
}
