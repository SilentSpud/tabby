//! Users: search, list, and one user's detail with flags, links, configs, roles and token actions.
use leptos::prelude::*;
use leptos::task::spawn_local;
use leptos_router::hooks::use_params_map;

use super::{AdminMe, Pager, TypedConfirm, short_time, yes_no};
use crate::api::{self, admin, types::*};
use crate::logic;
use crate::ui::{ErrorLine, Icon, Nf};

#[component]
pub fn Users() -> impl IntoView {
    let q = RwSignal::new(String::new());
    let page = RwSignal::new(1u32);
    let list = Resource::new(move || (q.get(), page.get()), |(q, p)| admin::users(q, p));
    let local = Resource::new(|| (), |_| admin::local_login());
    let me = expect_context::<AdminMe>().0;
    view! {
        <header class="adm-header">
            <h3>{tr!("admin.nav.users")}</h3>
            <div class="field adm-search">
                <input class="input" id="adm-q" type="search" placeholder=" " bind:value=q on:input=move |_| page.set(1) />
                <label for="adm-q">{tr!("admin.users.search")}</label>
            </div>
        </header>
        <Transition>
            {move || Suspend::new(async move {
                let show = me.is_superuser && local.await.unwrap_or(false);
                show.then(|| view! { <NewUser /> })
            })}
        </Transition>
        <Transition>
            {move || Suspend::new(async move {
                match list.await {
                    Ok(p) => {
                        let (pages, total) = (p.pages, p.total);
                        view! {
                            <table class="adm-table">
                                <thead>
                                    <tr>
                                        <th>{tr!("admin.col.id")}</th><th>{tr!("admin.col.username")}</th><th>{tr!("admin.col.email")}</th>
                                        <th>{tr!("admin.col.active")}</th><th>{tr!("admin.col.staff")}</th><th>{tr!("admin.col.configs")}</th>
                                        <th>{tr!("admin.col.joined")}</th><th>{tr!("admin.col.last_login")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {p.items.into_iter().map(|u| view! {
                                        <tr>
                                            <td class="mono">{u.id}</td>
                                            <td><a href=format!("/admin/users/{}", u.id)>{u.username}</a></td>
                                            <td>{u.email}</td>
                                            <td>{yes_no(u.is_active)}</td>
                                            <td>{if u.is_superuser { tr!("admin.users.super") } else { yes_no(u.is_staff) }}</td>
                                            <td class="mono">{u.config_count}</td>
                                            <td class="mono">{short_time(&u.date_joined)}</td>
                                            <td class="mono">{u.last_login.as_deref().map(short_time).unwrap_or_default()}</td>
                                        </tr>
                                    }).collect_view()}
                                </tbody>
                            </table>
                            <Pager page pages=Signal::stored(pages) total=Signal::stored(total) />
                        }.into_any()
                    }
                    Err(e) => view! { <p class="text-danger">{api::error_text(&e)}</p> }.into_any(),
                }
            })}
        </Transition>
    }
}

/// Local login accounts only come from here and `tabby user create`: there is no sign-up.
#[component]
fn NewUser() -> impl IntoView {
    let username = RwSignal::new(String::new());
    let email = RwSignal::new(String::new());
    let error = RwSignal::new(None::<String>);
    let navigate = leptos_router::hooks::use_navigate();
    let create = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        let navigate = navigate.clone();
        spawn_local(async move {
            match admin::create_user(username.get_untracked(), email.get_untracked()).await {
                Ok(u) => navigate(&format!("/admin/users/{}", u.id), Default::default()),
                Err(e) => error.set(Some(api::error_text(&e))),
            }
        });
    };
    view! {
        <form class="adm-card adm-inline-form" on:submit=create>
            <h5>{tr!("admin.users.new_user")}</h5>
            <ErrorLine message=error />
            <div class="field">
                <input class="input" id="adm-new-username" required placeholder=" " autocomplete="off" bind:value=username />
                <label for="adm-new-username">{tr!("admin.col.username")}</label>
            </div>
            <div class="field">
                <input class="input" id="adm-new-email" type="email" placeholder=" " autocomplete="off" bind:value=email />
                <label for="adm-new-email">{tr!("admin.col.email")}</label>
            </div>
            <button class="btn btn-primary btn-sm" type="submit">{tr!("admin.users.create")}</button>
        </form>
    }
}

#[component]
pub fn UserDetail() -> impl IntoView {
    let params = use_params_map();
    let id = move || params.read().get("id").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let refresh = RwSignal::new(0u32);
    let detail = Resource::new(move || (id(), refresh.get()), |(id, _)| admin::user_detail(id));
    view! {
        <Transition>
            {move || Suspend::new(async move {
                match detail.await {
                    Ok(d) => view! { <Detail d refresh /> }.into_any(),
                    Err(e) => view! { <p class="text-danger">{api::error_text(&e)}</p> }.into_any(),
                }
            })}
        </Transition>
    }
}

#[component]
fn Detail(d: AdminUserDetail, refresh: RwSignal<u32>) -> impl IntoView {
    let me = expect_context::<AdminMe>().0;
    let id = d.user.id;
    let error = RwSignal::new(None::<String>);
    let new_token = RwSignal::new(None::<String>);
    let delete_open = RwSignal::new(false);
    let reset_open = RwSignal::new(false);
    let deleted = RwSignal::new(false);
    let username = d.user.username.clone();

    let run = move |fut: std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), ServerFnError>>>>| {
        spawn_local(async move {
            match fut.await {
                Ok(()) => {
                    error.set(None);
                    refresh.update(|n| *n += 1);
                }
                Err(e) => error.set(Some(api::error_text(&e))),
            }
        });
    };
    let flag =
        move |patch: AdminUserPatch| run(Box::pin(async move { admin::update_user(id, patch).await.map(|_| ()) }));
    let toggles = [
        (
            tr!("admin.users.flag_active"),
            d.user.is_active,
            false,
            AdminUserPatch { is_active: Some(!d.user.is_active), ..Default::default() },
        ),
        (
            tr!("admin.users.flag_staff"),
            d.user.is_staff,
            true,
            AdminUserPatch { is_staff: Some(!d.user.is_staff), ..Default::default() },
        ),
        (
            tr!("admin.users.flag_superuser"),
            d.user.is_superuser,
            true,
            AdminUserPatch { is_superuser: Some(!d.user.is_superuser), ..Default::default() },
        ),
        (
            tr!("admin.users.flag_force_pro"),
            d.user.force_pro,
            false,
            AdminUserPatch { force_pro: Some(!d.user.force_pro), ..Default::default() },
        ),
    ];

    view! {
        <header class="adm-header">
            <a class="btn btn-link" href="/admin/users" title=tr!("admin.users.all")><Nf i=Icon::Back /></a>
            <h3>{d.user.username.clone()}</h3>
            <span class="text-muted mono">"#" {id} " · " {d.user.email.clone()}</span>
        </header>
        <ErrorLine message=error />
        <Show when=move || deleted.get()>
            <leptos_router::components::Redirect path="/admin/users" />
        </Show>
        <div class="adm-grid">
            <section class="adm-card">
                <h5>{tr!("admin.users.flags")}</h5>
                {toggles.into_iter().map(|(label, on, needs_super, patch)| {
                    let disabled = needs_super && !me.is_superuser;
                    view! {
                        <label class="switch" title=disabled.then(|| tr!("admin.users.needs_superuser"))>
                            <input type="checkbox" prop:checked=on disabled=disabled on:change=move |_| flag(patch.clone()) />
                            <span>{label}</span>
                        </label>
                    }
                }).collect_view()}
            </section>
            <section class="adm-card">
                <h5>{tr!("admin.users.connection_limit")}</h5>
                <p class="mono">{logic::limit_text(d.connection_limit)}</p>
                <table class="adm-table">
                    <tbody>
                        {d.roles.iter().map(|r| view! {
                            <tr><td>{r.name.clone()}</td><td class="mono">{logic::limit_text(r.max_connections)}</td><td class="text-muted">{r.source.clone()}</td></tr>
                        }).collect_view()}
                    </tbody>
                </table>
            </section>
            <section class="adm-card">
                <h5>{tr!("admin.users.sync_token")}</h5>
                <p class="text-muted">{tr!("admin.users.regenerate_help")}</p>
                <button class="btn btn-warning btn-sm" on:click=move |_| spawn_local(async move {
                    match admin::regenerate_token(id).await {
                        Ok(t) => new_token.set(Some(t)),
                        Err(e) => error.set(Some(api::error_text(&e))),
                    }
                })>
                    <Nf i=Icon::Rotate /><span>{tr!("admin.users.regenerate")}</span>
                </button>
                <Show when=move || new_token.with(Option::is_some)>
                    <p class="mono adm-token">{move || new_token.get().unwrap_or_default()}</p>
                </Show>
                <h5 class="mt-4">{tr!("admin.users.custom_gateway")}</h5>
                <p class="mono">{d.custom_connection_gateway.clone().unwrap_or_else(|| "–".into())}
                    {d.has_gateway_token.then(|| tr!("admin.users.with_token"))}</p>
                <Show when={let has = d.custom_connection_gateway.is_some(); move || has}>
                    <button class="btn btn-semi btn-sm" on:click=move |_| flag(AdminUserPatch { custom_connection_gateway: Some(None), ..Default::default() })>
                        {tr!("admin.users.clear_gateway")}
                    </button>
                </Show>
            </section>
            <section class="adm-card">
                <h5>{tr!("settings.logins")}</h5>
                <table class="adm-table">
                    <thead><tr><th>{tr!("admin.col.provider")}</th><th>{tr!("admin.col.uid")}</th><th>{tr!("admin.col.groups_read")}</th><th></th></tr></thead>
                    <tbody>
                        {d.social.iter().map(|s| {
                            let sid = s.id;
                            view! {
                                <tr>
                                    <td>{s.provider.clone()}</td>
                                    <td class="mono">{s.uid.clone()}</td>
                                    <td class="mono">{s.groups_refreshed_at.as_deref().map(short_time).unwrap_or_else(|| "–".into())}</td>
                                    <td><button class="btn btn-link btn-sm" title=tr!("common.disconnect") on:click=move |_| run(Box::pin(admin::delete_social(id, sid)))><Nf i=Icon::Close /></button></td>
                                </tr>
                            }
                        }).collect_view()}
                    </tbody>
                </table>
            </section>
            <section class="adm-card adm-wide">
                <h5>{tr!("admin.users.configs")}</h5>
                <table class="adm-table">
                    <thead><tr><th>{tr!("admin.col.id")}</th><th>{tr!("admin.col.name")}</th><th>{tr!("admin.col.size")}</th><th>{tr!("admin.col.version")}</th><th>{tr!("admin.col.modified")}</th><th></th></tr></thead>
                    <tbody>
                        {d.configs.iter().map(|c| {
                            let cid = c.id;
                            view! {
                                <tr>
                                    <td class="mono">{c.id}</td>
                                    <td>{c.name.clone()}</td>
                                    <td class="mono">{format!("{} B", c.size)}</td>
                                    <td class="mono">{c.last_used_with_version.clone().unwrap_or_default()}</td>
                                    <td class="mono">{short_time(&c.modified_at)}</td>
                                    <td><button class="btn btn-link btn-sm" title=tr!("admin.users.delete_config") on:click=move |_| run(Box::pin(admin::delete_config(cid)))><Nf i=Icon::Trash /></button></td>
                                </tr>
                            }
                        }).collect_view()}
                    </tbody>
                </table>
            </section>
            <section class="adm-card">
                <h5>{tr!("mfa.title")}</h5>
                <p>{match (d.mfa_totp, d.mfa_email) {
                    (false, false) => tr!("mfa.off"),
                    (true, false) => tr!("mfa.admin_totp"),
                    (false, true) => tr!("mfa.admin_email"),
                    (true, true) => tr!("mfa.admin_both"),
                }}</p>
                <Show when={let on = d.mfa_totp || d.mfa_email; move || on}>
                    <p class="text-muted">{tr!("mfa.admin_reset_help")}</p>
                    <button class="btn btn-warning btn-sm" on:click=move |_| reset_open.set(true)>
                        <Nf i=Icon::Rotate /><span>{tr!("mfa.admin_reset")}</span>
                    </button>
                </Show>
            </section>
            <Show when={let on = d.local_login; move || on}>
                <PasswordCard id has_password=d.has_password can=me.is_superuser refresh />
            </Show>
            <section class="adm-card adm-danger">
                <h5>{tr!("admin.users.delete")}</h5>
                <p class="text-muted">{tr!("admin.users.delete_help")}</p>
                <button class="btn btn-danger btn-sm" on:click=move |_| delete_open.set(true)>
                    <Nf i=Icon::Trash /><span>{tr!("admin.users.delete")}</span>
                </button>
            </section>
        </div>
        <TypedConfirm
            open=reset_open
            word=Signal::stored(username.clone())
            message=Signal::stored(tr!("mfa.admin_reset_confirm", name = username))
            action=tr!("mfa.admin_reset")
            on_confirm=move || run(Box::pin(admin::reset_mfa(id)))
        />
        <TypedConfirm
            open=delete_open
            word=Signal::stored(username.clone())
            message=Signal::stored(tr!("admin.users.delete_confirm", name = username))
            action=tr!("admin.users.delete")
            on_confirm=move || {
                let username = d.user.username.clone();
                spawn_local(async move {
                    match admin::delete_user(id, username).await {
                        Ok(()) => deleted.set(true),
                        Err(e) => error.set(Some(api::error_text(&e))),
                    }
                });
            }
        />
    }
}

#[component]
fn PasswordCard(id: i64, has_password: bool, can: bool, refresh: RwSignal<u32>) -> impl IntoView {
    let password = RwSignal::new(String::new());
    let error = RwSignal::new(None::<String>);
    let saved = RwSignal::new(false);
    let finish = move |r: Result<(), ServerFnError>| match r {
        Ok(()) => {
            password.set(String::new());
            error.set(None);
            saved.set(true);
            refresh.update(|n| *n += 1);
        }
        Err(e) => error.set(Some(api::error_text(&e))),
    };
    let set = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        spawn_local(async move { finish(admin::set_password(id, password.get_untracked()).await) });
    };
    let title = (!can).then(|| tr!("admin.users.needs_superuser"));
    view! {
        <section class="adm-card">
            <h5>{tr!("admin.users.password")}</h5>
            <p>{if has_password { tr!("admin.users.password_set") } else { tr!("admin.users.password_none") }}</p>
            <p class="text-muted">{tr!("admin.users.password_help")}</p>
            <ErrorLine message=error />
            <Show when=move || saved.get()>
                <p class="text-success">{tr!("admin.users.password_saved")}</p>
            </Show>
            <form on:submit=set title=title>
                <div class="field">
                    <input class="input" id="adm-password" type="password" required minlength="12" placeholder=" "
                        autocomplete="new-password" disabled=!can bind:value=password />
                    <label for="adm-password">{tr!("admin.users.new_password")}</label>
                </div>
                <button class="btn btn-warning btn-sm" type="submit" disabled=!can>{tr!("admin.users.set_password")}</button>
                <Show when=move || has_password>
                    <button class="btn btn-semi btn-sm" type="button" disabled=!can
                        on:click=move |_| spawn_local(async move { finish(admin::clear_password(id).await) })>
                        {tr!("admin.users.clear_password")}
                    </button>
                </Show>
            </form>
        </section>
    }
}
