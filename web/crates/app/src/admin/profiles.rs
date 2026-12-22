//! Connection profiles shared through roles (`core::shared_profiles`). Changes need a superuser.
use leptos::prelude::*;
use leptos::task::spawn_local;

use super::AdminMe;
use crate::api::{self, admin, types::*};
use crate::logic::{self, ProfileForm};
use crate::ui::{ErrorLine, Icon, Nf};

#[component]
pub fn Profiles() -> impl IntoView {
    let refresh = RwSignal::new(0u32);
    // One each: a second call in the same future would run without the server's context
    let profiles = Resource::new(move || refresh.get(), |_| admin::profiles());
    let roles = Resource::new(move || refresh.get(), |_| admin::roles());
    let me = expect_context::<AdminMe>().0;
    let can_edit = me.is_superuser;
    view! {
        <header class="adm-header">
            <h3>{tr!("admin.nav.profiles")}</h3>
            <span class="text-muted">{tr!("admin.profiles.help")}</span>
        </header>
        {(!can_edit).then(|| view! { <p class="alert alert-warning"><Nf i=Icon::Warning /><span>{tr!("admin.profiles.read_only")}</span></p> })}
        <Transition>
            {move || Suspend::new(async move {
                match (profiles.await, roles.await) {
                    (Ok(profiles), Ok(roles)) => {
                        let new_roles = roles.clone();
                        view! {
                            <div class="adm-grid">
                                {profiles.into_iter().map(|p| view! { <ProfileCard profile=p roles=roles.clone() refresh can_edit /> }).collect_view()}
                                {can_edit.then(|| view! {
                                    <section class="adm-card">
                                        <h5>{tr!("admin.profiles.new")}</h5>
                                        <ProfileEditor
                                            input=SharedProfileInput { kind: "ssh".into(), ..Default::default() }
                                            roles=new_roles
                                            refresh
                                        />
                                    </section>
                                })}
                            </div>
                        }.into_any()
                    }
                    (Err(e), _) | (_, Err(e)) => view! { <p class="text-danger">{api::error_text(&e)}</p> }.into_any(),
                }
            })}
        </Transition>
    }
}

#[component]
fn ProfileCard(profile: SharedProfile, roles: Vec<Role>, refresh: RwSignal<u32>, can_edit: bool) -> impl IntoView {
    let error = RwSignal::new(None::<String>);
    let id = profile.id;
    let seen_by: Vec<String> = roles.iter().filter(|r| profile.roles.contains(&r.id)).map(|r| r.name.clone()).collect();
    let options: Vec<(String, String)> = profile
        .options
        .iter()
        .map(|(k, v)| (k.clone(), v.as_str().map(str::to_owned).unwrap_or_else(|| v.to_string())))
        .collect();
    let input = SharedProfileInput {
        id: Some(id),
        name: profile.name.clone(),
        kind: profile.kind.clone(),
        options: profile.options,
        roles: profile.roles,
    };
    view! {
        <section class="adm-card">
            <h5>
                {profile.name}
                <small class="text-muted mono">" · " {profile.kind} " · " {profile.app_id}</small>
            </h5>
            <div class="list">
                {options.into_iter().map(|(k, v)| view! {
                    <div class="list-row"><span class="text-muted">{k}</span><span class="mono grow">{v}</span></div>
                }).collect_view()}
            </div>
            <p class="text-muted mt-2">
                {tr!("admin.profiles.roles")} ": "
                {if seen_by.is_empty() { tr!("admin.profiles.no_role") } else { seen_by.join(", ") }}
            </p>
            <ErrorLine message=error />
            {can_edit.then(|| view! {
                <details>
                    <summary>{tr!("admin.profiles.edit")}</summary>
                    <ProfileEditor input roles refresh />
                    <button class="btn btn-danger btn-sm mt-2" on:click=move |_| spawn_local(async move {
                        match admin::delete_profile(id).await {
                            Ok(()) => refresh.update(|n| *n += 1),
                            Err(e) => error.set(Some(api::error_text(&e))),
                        }
                    })>
                        <Nf i=Icon::Trash /><span>{tr!("admin.profiles.delete")}</span>
                    </button>
                </details>
            })}
        </section>
    }
}

#[component]
fn ProfileEditor(input: SharedProfileInput, roles: Vec<Role>, refresh: RwSignal<u32>) -> impl IntoView {
    let id = input.id;
    let form = logic::split_profile_options(&input.kind, &input.options);
    let name = RwSignal::new(input.name);
    let kind = RwSignal::new(input.kind);
    let host = RwSignal::new(form.host);
    let port = RwSignal::new(form.port);
    let user = RwSignal::new(form.user);
    let url = RwSignal::new(form.url);
    let more = RwSignal::new(form.more);
    let chosen = RwSignal::new(input.roles);
    let error = RwSignal::new(None::<String>);
    let has = move |field: &'static str| kind.with(|k| logic::profile_fields(k).contains(&field));
    let save = move |_| {
        let form = ProfileForm {
            host: host.get_untracked(),
            port: port.get_untracked(),
            user: user.get_untracked(),
            url: url.get_untracked(),
            more: more.get_untracked(),
        };
        let kind = kind.get_untracked();
        let options = match logic::join_profile_options(&kind, &form) {
            Ok(options) => options,
            Err(message) => return error.set(Some(message)),
        };
        let input = SharedProfileInput { id, name: name.get_untracked(), kind, options, roles: chosen.get_untracked() };
        spawn_local(async move {
            match admin::save_profile(input).await {
                Ok(_) => refresh.update(|n| *n += 1),
                Err(e) => error.set(Some(api::error_text(&e))),
            }
        });
    };
    let field = move |label: String, sig: RwSignal<String>, placeholder: String| {
        view! {
            <label class="adm-field">
                <span>{label}</span>
                <input class="input" type="text" placeholder=placeholder bind:value=sig />
            </label>
        }
    };
    view! {
        <div class="adm-form">
            <ErrorLine message=error />
            {field(tr!("admin.profiles.name"), name, String::new())}
            <label class="adm-field">
                <span>{tr!("admin.profiles.type")}</span>
                <select class="input" prop:value=move || kind.get() on:change:target=move |ev| kind.set(ev.target().value())>
                    {[("ssh", "SSH"), ("telnet", "Telnet"), ("websocket", "WebSocket")].map(|(value, label)| view! {
                        <option value=value selected=move || kind.with(|k| k == value)>{label}</option>
                    })}
                </select>
            </label>
            <Show when=move || has("host")>{field(tr!("admin.profiles.host"), host, "host.example.com".into())}</Show>
            <Show when=move || has("port")>
                {field(tr!("admin.profiles.port"), port, if kind.get() == "ssh" { "22".into() } else { "23".into() })}
            </Show>
            <Show when=move || has("user")>{field(tr!("admin.profiles.user"), user, tr!("admin.profiles.user_placeholder"))}</Show>
            <Show when=move || has("url")>{field(tr!("admin.profiles.url"), url, "wss://…".into())}</Show>
            <label class="adm-field">
                <span>{tr!("admin.profiles.more")}</span>
                <textarea class="input mono" rows="3" spellcheck="false" bind:value=more></textarea>
                <small class="text-muted">{tr!("admin.profiles.more_help")}</small>
            </label>
            <div class="adm-field">
                <span>{tr!("admin.profiles.roles")}</span>
                {roles.into_iter().map(|role| {
                    let rid = role.id;
                    let label = if role.is_default { tr!("admin.profiles.everyone", name = role.name) } else { role.name };
                    view! {
                        <label class="switch">
                            <input
                                type="checkbox"
                                prop:checked=move || chosen.with(|c| c.contains(&rid))
                                on:change:target=move |ev| {
                                    let on = ev.target().checked();
                                    chosen.update(|c| {
                                        c.retain(|id| *id != rid);
                                        if on {
                                            c.push(rid);
                                        }
                                    });
                                }
                            />
                            <span>{label}</span>
                        </label>
                    }
                }).collect_view()}
            </div>
            <button class="btn btn-primary btn-sm mt-2" on:click=save>{tr!("admin.profiles.save")}</button>
        </div>
    }
}
