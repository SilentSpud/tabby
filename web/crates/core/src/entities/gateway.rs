//! `app_gateway`: the shared connection gateways.

use sea_orm::entity::prelude::*;

/// A connection gateway.
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
#[sea_orm(table_name = "app_gateway")]
pub struct Model {
    #[sea_orm(primary_key)]
    pub id: i64,
    pub host: String,
    /// Where clients connect.
    pub port: i32,
    pub enabled: bool,
    /// `wss://` rather than `ws://`.
    pub secure: bool,
    /// The mTLS port this server asks for client tokens on.
    pub admin_port: i32,
}

/// None: nothing references a gateway.
#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
