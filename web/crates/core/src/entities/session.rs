//! `tabby_session`: server-side browser sessions.

use chrono::{DateTime, Utc};
use sea_orm::entity::prelude::*;

/// One session; the cookie holds its `id`.
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
#[sea_orm(table_name = "tabby_session")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: String,
    /// JSON object.
    #[sea_orm(column_type = "Text")]
    pub data: String,
    pub expiry_date: DateTime<Utc>,
    /// The logged-in user, kept in step with `data` so their sessions can be ended together (m0006).
    pub user_id: Option<i64>,
}

/// None: `user_id` is not declared as a relation.
#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
