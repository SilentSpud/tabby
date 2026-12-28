//! Per-setting edits of a config's document, so that two clients changing different settings merge instead of
//! overwriting each other. The desktop app's `syncDiff.ts` applies the same changes the same way.
use serde_json::{Map, Value};

/// One step of a change's path.
#[derive(Clone, Debug, PartialEq)]
pub enum Segment {
    Key(String),
    /// The element of an array whose `id` field is this.
    Id(String),
}

/// One edit of the document, at a path from its root.
#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    Set(Vec<Segment>, Value),
    Delete(Vec<Segment>),
}

/// A change that couldn't be read or applied; `index` is its position in the request.
#[derive(Debug, PartialEq, thiserror::Error)]
#[error("Change {index}: {message}")]
pub struct ChangeError {
    pub index: usize,
    pub message: String,
}

/// The stored document isn't something changes can be applied to.
#[derive(Debug, PartialEq, thiserror::Error)]
pub enum DocumentError {
    /// Ciphertext: only the client holding the vault can change it.
    #[error("the config is encrypted")]
    Encrypted,
    #[error("the config is not a YAML mapping: {0}")]
    Unreadable(String),
}

fn err(index: usize, message: impl Into<String>) -> ChangeError {
    ChangeError { index, message: message.into() }
}

/// Reads the `changes` array of a request.
pub fn parse_changes(value: &Value) -> Result<Vec<Change>, ChangeError> {
    let Value::Array(items) = value else {
        return Err(err(0, "expected a list of changes"));
    };
    items.iter().enumerate().map(|(index, item)| parse_change(index, item)).collect()
}

fn parse_change(index: usize, item: &Value) -> Result<Change, ChangeError> {
    let Value::Object(fields) = item else { return Err(err(index, "expected an object")) };
    let Some(Value::Array(raw)) = fields.get("path") else { return Err(err(index, "path must be a list")) };
    if raw.is_empty() {
        return Err(err(index, "path must not be empty"));
    }
    let path = raw
        .iter()
        .enumerate()
        .map(|(n, seg)| match seg {
            Value::String(key) => Ok(Segment::Key(key.clone())),
            Value::Object(sel) if sel.len() == 1 => match sel.get("id") {
                Some(Value::String(id)) => Ok(Segment::Id(id.clone())),
                _ => Err(err(index, format!("path segment {n} must be a string or {{\"id\": <string>}}"))),
            },
            _ => Err(err(index, format!("path segment {n} must be a string or {{\"id\": <string>}}"))),
        })
        .collect::<Result<Vec<_>, _>>()?;
    match (fields.get("delete"), fields.get("value")) {
        (Some(Value::Bool(true)), None) => Ok(Change::Delete(path)),
        (None, Some(value)) => Ok(Change::Set(path, value.clone())),
        _ => Err(err(index, "expected either a value or \"delete\": true")),
    }
}

/// Applies `changes` in order; on an error `doc` may be partly changed, so pass a copy.
pub fn apply_changes(doc: &mut Map<String, Value>, changes: &[Change]) -> Result<(), ChangeError> {
    let mut root = Value::Object(std::mem::take(doc));
    let result = changes.iter().enumerate().try_for_each(|(index, change)| {
        let (path, value) = match change {
            Change::Set(path, value) => (path, Some(value)),
            Change::Delete(path) => (path, None),
        };
        apply_one(&mut root, path, value).map_err(|message| err(index, message))
    });
    if let Value::Object(map) = root {
        *doc = map;
    }
    result
}

fn has_id(item: &Value, id: &str) -> bool {
    item.get("id").and_then(Value::as_str) == Some(id)
}

fn apply_one(root: &mut Value, path: &[Segment], value: Option<&Value>) -> Result<(), String> {
    let (last, parents) = path.split_last().ok_or("path must not be empty")?;
    let create = value.is_some();
    let mut cur = root;
    for (n, seg) in parents.iter().enumerate() {
        let next = parents.get(n + 1).unwrap_or(last);
        // A missing or null intermediate is created by a set; a delete through it has nothing to do
        let empty = || if matches!(next, Segment::Id(_)) { Value::Array(vec![]) } else { Value::Object(Map::new()) };
        cur = match seg {
            Segment::Key(key) => {
                let Value::Object(map) = cur else { return Err(format!("path segment {n} is not inside an object")) };
                if !create && map.get(key).is_none_or(Value::is_null) {
                    return Ok(());
                }
                let child = map.entry(key.clone()).or_insert(Value::Null);
                if child.is_null() {
                    *child = empty();
                }
                child
            }
            Segment::Id(id) => {
                let Value::Array(items) = cur else { return Err(format!("path segment {n} is not inside a list")) };
                match items.iter().position(|item| has_id(item, id)) {
                    Some(at) => &mut items[at],
                    None if !create => return Ok(()),
                    None => {
                        items.push(Value::Object(Map::from_iter([("id".to_owned(), Value::String(id.clone()))])));
                        items.last_mut().expect("just pushed")
                    }
                }
            }
        };
    }
    let n = parents.len();
    match (last, cur) {
        (Segment::Key(key), Value::Object(map)) => {
            match value {
                Some(v) => map.insert(key.clone(), v.clone()),
                None => map.remove(key),
            };
        }
        (Segment::Id(id), Value::Array(items)) => {
            let at = items.iter().position(|item| has_id(item, id));
            match (value, at) {
                (Some(v), Some(at)) => items[at] = v.clone(),
                (Some(v), None) => items.push(v.clone()),
                (None, Some(at)) => {
                    items.remove(at);
                }
                (None, None) => {}
            }
        }
        (Segment::Key(_), _) => return Err(format!("path segment {n} is not inside an object")),
        (Segment::Id(_), _) => return Err(format!("path segment {n} is not inside a list")),
    }
    Ok(())
}

/// Parses stored content as the desktop app does (js-yaml); an empty document is an empty mapping.
pub fn parse_document(content: &str) -> Result<Map<String, Value>, DocumentError> {
    let mut yaml: serde_yaml_ng::Value =
        serde_yaml_ng::from_str(content).map_err(|e| DocumentError::Unreadable(e.to_string()))?;
    yaml.apply_merge().map_err(|e| DocumentError::Unreadable(e.to_string()))?;
    let doc = match to_json(yaml).map_err(DocumentError::Unreadable)? {
        Value::Null => Map::new(),
        Value::Object(map) => map,
        _ => return Err(DocumentError::Unreadable("not a mapping".into())),
    };
    if doc.get("encrypted") == Some(&Value::Bool(true)) {
        return Err(DocumentError::Encrypted);
    }
    Ok(doc)
}

fn to_json(yaml: serde_yaml_ng::Value) -> Result<Value, String> {
    use serde_yaml_ng::Value as Y;
    Ok(match yaml {
        Y::Null => Value::Null,
        Y::Bool(b) => Value::Bool(b),
        Y::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.into()
            } else if let Some(u) = n.as_u64() {
                u.into()
            } else {
                let f = n.as_f64().unwrap_or(f64::NAN);
                serde_json::Number::from_f64(f).map(Value::Number).ok_or("a number that isn't finite")?
            }
        }
        Y::String(s) => Value::String(s),
        Y::Sequence(items) => Value::Array(items.into_iter().map(to_json).collect::<Result<_, _>>()?),
        Y::Mapping(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| {
                    // JavaScript objects have string keys only, so js-yaml reads `1:` as "1" too
                    let key = match k {
                        Y::String(s) => s,
                        Y::Bool(b) => b.to_string(),
                        Y::Number(n) => n.to_string(),
                        Y::Null => "null".to_owned(),
                        _ => return Err("a mapping key that isn't a scalar".to_owned()),
                    };
                    Ok((key, to_json(v)?))
                })
                .collect::<Result<_, _>>()?,
        ),
        Y::Tagged(tagged) => to_json(tagged.value)?,
    })
}

/// JSON, which is YAML too: every string comes out quoted, so no YAML reader (js-yaml 4.1 and other YAML 1.1
/// readers included) can take one for a number, as happened to the vault salt (`configSerialization.ts`).
pub fn serialize_document(doc: &Map<String, Value>) -> String {
    let mut text = serde_json::to_string_pretty(doc).expect("JSON values always serialize");
    text.push('\n');
    text
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    /// The vectors shared with the desktop app's `syncDiff.test.ts`.
    #[test]
    fn shared_vectors() {
        let cases: Value = serde_json::from_str(include_str!("../tests/fixtures/setting-changes.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let mut doc = obj(case["doc"].clone());
            let result = parse_changes(&case["changes"]).and_then(|c| apply_changes(&mut doc, &c));
            match case.get("error") {
                Some(index) => assert_eq!(result.map_err(|e| e.index as u64).err(), index.as_u64(), "{name}"),
                None => {
                    assert_eq!(result, Ok(()), "{name}");
                    assert_eq!(Value::Object(doc), case["result"], "{name}");
                }
            }
        }
    }

    #[test]
    fn malformed_changes() {
        let bad = [
            json!({"path": []}),
            json!({"path": "a", "value": 1}),
            json!({"path": [1], "value": 1}),
            json!({"path": [{"id": 1}], "value": 1}),
            json!({"path": [{"id": "a", "x": 1}], "value": 1}),
            json!({"path": ["a"]}),
            json!({"path": ["a"], "delete": false}),
            json!({"path": ["a"], "delete": true, "value": 1}),
            json!(["a"]),
        ];
        for (n, item) in bad.into_iter().enumerate() {
            let changes = json!([{"path": ["ok"], "value": 1}, item]);
            assert_eq!(parse_changes(&changes).unwrap_err().index, 1, "{n}");
        }
        assert!(parse_changes(&json!({})).is_err());
        assert_eq!(
            parse_changes(&json!([{"path": ["a", {"id": "x"}], "delete": true}])).unwrap(),
            vec![Change::Delete(vec![Segment::Key("a".into()), Segment::Id("x".into())])]
        );
    }

    #[test]
    fn documents() {
        assert_eq!(parse_document("").unwrap(), Map::new());
        assert_eq!(parse_document("{}").unwrap(), Map::new());
        let doc = parse_document("a: 1\n1: x\nb: [true, null, 1.5, 'x']\nbase: &b {k: 1}\nc:\n  <<: *b\n  j: 2\n");
        assert_eq!(
            Value::Object(doc.unwrap()),
            json!({"a": 1, "1": "x", "b": [true, null, 1.5, "x"], "base": {"k": 1}, "c": {"k": 1, "j": 2}})
        );
        assert_eq!(parse_document("encrypted: true\nvault: x\n"), Err(DocumentError::Encrypted));
        assert!(parse_document("encrypted: false\n").is_ok());
        assert!(matches!(parse_document("- a\n"), Err(DocumentError::Unreadable(_))));
        assert!(matches!(parse_document("a: .nan\n"), Err(DocumentError::Unreadable(_))));
        assert!(matches!(parse_document("a: [\n"), Err(DocumentError::Unreadable(_))));
    }

    #[test]
    fn serialized_strings_stay_strings() {
        let doc = obj(json!({"salt": "5631e17759586923", "n": "1_000", "o": "0777", "y": "yes", "i": 7}));
        let text = serialize_document(&doc);
        assert!(text.contains("\"5631e17759586923\""), "{text}");
        assert_eq!(parse_document(&text).unwrap(), doc);
    }
}
