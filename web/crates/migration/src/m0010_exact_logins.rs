//! Compares usernames and provider ids byte for byte on MariaDB/MySQL, as the other databases do. Their default
//! collation ignores case and accents, so `José` at the proxy or provider logged in to `jose`'s account.
use sea_orm::{DatabaseBackend, Statement};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m0010_exact_logins"
    }
}

const COLUMNS: [(&str, &str, u16); 2] = [("app_user", "username", 150), ("social_auth_usersocialauth", "uid", 255)];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        if manager.get_database_backend() != DatabaseBackend::MySql {
            return Ok(());
        }
        let db = manager.get_connection();
        for (table, column, len) in COLUMNS {
            let row = db
                .query_one_raw(Statement::from_sql_and_values(
                    DatabaseBackend::MySql,
                    "SELECT CONVERT(character_set_name USING utf8mb4) AS cs FROM information_schema.columns \
                     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?",
                    [table.into(), column.into()],
                ))
                .await?
                .ok_or_else(|| DbErr::Migration(format!("{table}.{column} is missing")))?;
            // The column's own charset: a wider one could outgrow an old table's index limit
            let charset: String = row.try_get("", "cs")?;
            db.execute_unprepared(&format!(
                "ALTER TABLE {table} MODIFY {column} varchar({len}) CHARACTER SET {charset} COLLATE {charset}_bin NOT NULL"
            ))
            .await?;
        }
        Ok(())
    }

    /// Going back could fail on names that now differ only by case, and Django runs on the exact columns too
    async fn down(&self, _: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
