//! Connection profiles that administrators share with roles (Eugeny/tabby-web#26).
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m0011_shared_profiles"
    }
}

#[derive(DeriveIden)]
enum TabbySharedProfile {
    Table,
    Id,
    Name,
    Kind,
    Options,
}

#[derive(DeriveIden)]
enum TabbyRoleProfile {
    Table,
    RoleId,
    ProfileId,
}

#[derive(DeriveIden)]
enum TabbyRole {
    Table,
    Id,
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // options is JSON kept as text, like tabby_role_rule.params
        manager
            .create_table(
                Table::create()
                    .table(TabbySharedProfile::Table)
                    .if_not_exists()
                    .col(ColumnDef::new(TabbySharedProfile::Id).big_integer().not_null().auto_increment().primary_key())
                    .col(ColumnDef::new(TabbySharedProfile::Name).string_len(150).not_null().unique_key())
                    .col(ColumnDef::new(TabbySharedProfile::Kind).string_len(32).not_null())
                    .col(ColumnDef::new(TabbySharedProfile::Options).text().not_null())
                    .to_owned(),
            )
            .await?;
        manager
            .create_table(
                Table::create()
                    .table(TabbyRoleProfile::Table)
                    .if_not_exists()
                    .col(ColumnDef::new(TabbyRoleProfile::RoleId).big_integer().not_null())
                    .col(ColumnDef::new(TabbyRoleProfile::ProfileId).big_integer().not_null())
                    .primary_key(Index::create().col(TabbyRoleProfile::RoleId).col(TabbyRoleProfile::ProfileId))
                    .foreign_key(
                        ForeignKey::create()
                            .name("tabby_role_profile_role_id_fk")
                            .from(TabbyRoleProfile::Table, TabbyRoleProfile::RoleId)
                            .to(TabbyRole::Table, TabbyRole::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("tabby_role_profile_profile_id_fk")
                            .from(TabbyRoleProfile::Table, TabbyRoleProfile::ProfileId)
                            .to(TabbySharedProfile::Table, TabbySharedProfile::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_index(
                Index::create()
                    .name("tabby_role_profile_profile_id")
                    .table(TabbyRoleProfile::Table)
                    .col(TabbyRoleProfile::ProfileId)
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        for table in [TabbyRoleProfile::Table.into_iden(), TabbySharedProfile::Table.into_iden()] {
            manager.drop_table(Table::drop().table(table).if_exists().to_owned()).await?;
        }
        Ok(())
    }
}
