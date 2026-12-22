//! Two-step login: a user's authenticator secret and email-code choice, their recovery codes, and the one-time
//! codes sent by email. New tables only, so a Django rollback still runs (it just skips the second step).
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m0009_mfa"
    }
}

#[derive(DeriveIden)]
enum TabbyMfa {
    Table,
    UserId,
    TotpSecret,
    TotpPending,
    TotpLastStep,
    EmailEnabled,
    Failures,
    LastFailure,
    UpdatedAt,
}

#[derive(DeriveIden)]
enum TabbyMfaRecovery {
    Table,
    Id,
    UserId,
    CodeHash,
    UsedAt,
}

#[derive(DeriveIden)]
enum TabbyMfaCode {
    Table,
    UserId,
    Purpose,
    CodeHash,
    ExpiresAt,
    Attempts,
}

#[derive(DeriveIden)]
enum AppUser {
    Table,
    Id,
}

/// datetime(6) on MySQL, as m0004: a MySQL `timestamp` stops at 2038 and may auto-update.
fn datetime(manager: &SchemaManager, name: impl IntoIden) -> ColumnDef {
    let mut col = ColumnDef::new(name);
    match manager.get_database_backend() {
        sea_orm::DatabaseBackend::MySql => col.custom(Alias::new("datetime(6)")),
        _ => col.timestamp_with_time_zone(),
    };
    col
}

fn user_fk(name: &str, table: impl IntoIden, col: impl IntoIden) -> ForeignKeyCreateStatement {
    ForeignKey::create()
        .name(name)
        .from(table, col)
        .to(AppUser::Table, AppUser::Id)
        .on_delete(ForeignKeyAction::Cascade)
        .to_owned()
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(TabbyMfa::Table)
                    .if_not_exists()
                    .col(ColumnDef::new(TabbyMfa::UserId).big_integer().not_null().primary_key())
                    .col(ColumnDef::new(TabbyMfa::TotpSecret).text().null())
                    .col(ColumnDef::new(TabbyMfa::TotpPending).text().null())
                    .col(ColumnDef::new(TabbyMfa::TotpLastStep).big_integer().null())
                    .col(ColumnDef::new(TabbyMfa::EmailEnabled).boolean().not_null().default(false))
                    .col(ColumnDef::new(TabbyMfa::Failures).integer().not_null().default(0))
                    .col(datetime(manager, TabbyMfa::LastFailure).null())
                    .col(datetime(manager, TabbyMfa::UpdatedAt).not_null())
                    .foreign_key(&mut user_fk("tabby_mfa_user_id_fk", TabbyMfa::Table, TabbyMfa::UserId))
                    .to_owned(),
            )
            .await?;
        manager
            .create_table(
                Table::create()
                    .table(TabbyMfaRecovery::Table)
                    .if_not_exists()
                    .col(ColumnDef::new(TabbyMfaRecovery::Id).big_integer().not_null().auto_increment().primary_key())
                    .col(ColumnDef::new(TabbyMfaRecovery::UserId).big_integer().not_null())
                    .col(ColumnDef::new(TabbyMfaRecovery::CodeHash).string_len(64).not_null())
                    .col(datetime(manager, TabbyMfaRecovery::UsedAt).null())
                    .foreign_key(&mut user_fk(
                        "tabby_mfa_recovery_user_id_fk",
                        TabbyMfaRecovery::Table,
                        TabbyMfaRecovery::UserId,
                    ))
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("tabby_mfa_recovery_user_code")
                    .table(TabbyMfaRecovery::Table)
                    .col(TabbyMfaRecovery::UserId)
                    .col(TabbyMfaRecovery::CodeHash)
                    .to_owned(),
            )
            .await?;
        manager
            .create_table(
                Table::create()
                    .table(TabbyMfaCode::Table)
                    .if_not_exists()
                    .col(ColumnDef::new(TabbyMfaCode::UserId).big_integer().not_null())
                    .col(ColumnDef::new(TabbyMfaCode::Purpose).string_len(16).not_null())
                    .col(ColumnDef::new(TabbyMfaCode::CodeHash).string_len(64).not_null())
                    .col(datetime(manager, TabbyMfaCode::ExpiresAt).not_null())
                    .col(ColumnDef::new(TabbyMfaCode::Attempts).integer().not_null().default(0))
                    .primary_key(Index::create().col(TabbyMfaCode::UserId).col(TabbyMfaCode::Purpose))
                    .foreign_key(&mut user_fk("tabby_mfa_code_user_id_fk", TabbyMfaCode::Table, TabbyMfaCode::UserId))
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        for table in [TabbyMfaCode::Table.into_iden(), TabbyMfaRecovery::Table.into_iden(), TabbyMfa::Table.into_iden()]
        {
            manager.drop_table(Table::drop().table(table).if_exists().to_owned()).await?;
        }
        Ok(())
    }
}
