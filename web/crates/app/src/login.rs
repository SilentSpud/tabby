//! `/login`: one button per configured provider, in the first HTML (Angular's `LoginComponent`), and the local
//! login form when `LOCAL_LOGIN` is on.
use leptos::prelude::*;
use leptos::task::spawn_local;
use leptos_router::components::Redirect;

use crate::api::{self, types::LoginState, types::Provider};
use crate::browser;
use crate::ui::{ErrorLine, Icon, Nf};

#[component]
pub fn Login() -> impl IntoView {
    let state = Resource::new_blocking(|| (), |_| api::get_login_state());
    view! {
        <div class="login">
            <Suspense>
                {move || Suspend::new(async move {
                    match state.await {
                        // F15: nothing to do here once signed in
                        Ok(LoginState { logged_in: true, .. }) => view! { <Redirect path="/" /> }.into_any(),
                        Ok(LoginState { providers, local_login, .. }) => view! {
                            <div class="login-view login-stack">
                            {local_login.then(|| view! { <LocalLogin /> })}
                            {(local_login && !providers.is_empty()).then(|| view! { <p class="login-or text-muted">{tr!("login.or")}</p> })}
                            {(!local_login || !providers.is_empty()).then(|| view! { <Providers providers /> })}
                            </div>
                        }.into_any(),
                        Err(e) => view! { <p class="text-muted">{api::error_text(&e)}</p> }.into_any(),
                    }
                })}
            </Suspense>
        </div>
    }
}

#[component]
fn LocalLogin() -> impl IntoView {
    let username = RwSignal::new(String::new());
    let password = RwSignal::new(String::new());
    let error = RwSignal::new(None::<String>);
    let busy = RwSignal::new(false);
    let submit = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        busy.set(true);
        spawn_local(async move {
            let status = browser::local_login(username.get_untracked(), password.get_untracked()).await;
            busy.set(false);
            match status {
                200 => return browser::go("/"),
                400 => error.set(Some(tr!("login.invalid"))),
                429 => error.set(Some(tr!("login.locked"))),
                _ => error.set(Some(tr!("login.failed"))),
            }
            password.set(String::new());
        });
    };
    view! {
        <form class="login-local" on:submit=submit>
            <ErrorLine message=error />
            <div class="field">
                <input class="input" id="login-username" name="username" required placeholder=" "
                    autocomplete="username" autocapitalize="none" bind:value=username />
                <label for="login-username">{tr!("login.username")}</label>
            </div>
            <div class="field">
                <input class="input" id="login-password" name="password" type="password" required placeholder=" "
                    autocomplete="current-password" bind:value=password />
                <label for="login-password">{tr!("login.password")}</label>
            </div>
            <button class="btn btn-primary" type="submit" disabled=move || busy.get()>{tr!("login.log_in")}</button>
        </form>
    }
}

#[component]
fn Providers(providers: Vec<Provider>) -> impl IntoView {
    if providers.is_empty() {
        return view! {
            <div class="login-view login-none">
                <p>{tr!("login.no_providers")}</p>
                <p class="text-muted">{tr!("login.contact_admin")}</p>
            </div>
        }
        .into_any();
    }
    view! {
        <div class="login-view login-buttons">
            {providers
                .into_iter()
                .map(|p| {
                    view! {
                        <a class=format!("btn {}", p.cls) href=format!("/api/1/auth/social/login/{}", p.id) rel="external">
                            <Nf i=Icon::for_provider(&p.icon) />
                            <span>{tr!("login.log_in_with", name = p.name)}</span>
                        </a>
                    }
                })
                .collect_view()}
        </div>
    }
    .into_any()
}
