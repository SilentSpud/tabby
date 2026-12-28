//! The error type the services return.

use std::collections::BTreeMap;

/// Errors the services return; the server maps each to DRF's response shape.
#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("database error: {0}")]
    Db(#[from] sea_orm::DbErr),
    #[error("not found")]
    NotFound,
    #[error("forbidden")]
    Forbidden,
    /// Field errors, DRF's `{"field": ["message"]}`.
    #[error("invalid input")]
    Invalid(BTreeMap<String, Vec<String>>),
    #[error("{0}")]
    Unavailable(String),
    /// A conditional write found the row at another revision than the caller expected.
    #[error("revision changed")]
    RevisionChanged,
    /// The request can't be done on the row as it is, `{"code": ...}` (409).
    #[error("conflict: {0}")]
    Conflict(&'static str),
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}

impl CoreError {
    /// [`CoreError::Invalid`] with one message about one field.
    pub fn field(field: &str, message: impl Into<String>) -> Self {
        CoreError::Invalid(BTreeMap::from([(field.to_owned(), vec![message.into()])]))
    }
}

/// Result of a service call.
pub type CoreResult<T> = Result<T, CoreError>;
