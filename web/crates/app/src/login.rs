//! `/login`: one button per configured provider, in the first HTML (Angular's `LoginComponent`), and the local
//! login form when `LOCAL_LOGIN` is on. A login that passed its first step and owes a code shows the challenge.
use leptos::prelude::*;
use leptos::task::spawn_local;
use leptos_router::components::Redirect;

use crate::api::{self, types::LoginState, types::MfaChallenge, types::Provider};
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
                        Ok(LoginState { mfa: Some(challenge), .. }) => view! { <Challenge challenge /> }.into_any(),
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
                // A second step is owed: the page renders the challenge now
                202 => return browser::go("/login"),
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

#[component]
fn Challenge(challenge: MfaChallenge) -> impl IntoView {
    let method = RwSignal::new(if challenge.totp { "totp" } else { "email" });
    let code = RwSignal::new(String::new());
    let error = RwSignal::new(None::<String>);
    let note = RwSignal::new(None::<String>);
    let busy = RwSignal::new(false);
    let email_code = move || {
        busy.set(true);
        spawn_local(async move {
            let status = browser::mfa_email().await;
            busy.set(false);
            match status {
                200 => {
                    error.set(None);
                    note.set(Some(tr!("mfa.email_sent")));
                    method.set("email");
                }
                410 => browser::go("/login"),
                409 => error.set(Some(tr!("mfa.resend_wait"))),
                _ => error.set(Some(tr!("mfa.failed"))),
            }
        });
    };
    let submit = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        busy.set(true);
        spawn_local(async move {
            let (status, next) = browser::mfa_verify(method.get_untracked(), code.get_untracked()).await;
            busy.set(false);
            match status {
                200 => return browser::go(next.as_deref().unwrap_or("/")),
                400 => error.set(Some(tr!("mfa.invalid"))),
                410 => error.set(Some(tr!("mfa.expired"))),
                429 => error.set(Some(tr!("mfa.locked"))),
                _ => error.set(Some(tr!("mfa.failed"))),
            }
            code.set(String::new());
        });
    };
    let cancel = move |_| {
        spawn_local(async move {
            browser::mfa_cancel().await;
            browser::go("/login");
        })
    };
    view! {
        <div class="login-view login-stack">
            <form class="login-local" on:submit=submit>
                <h4>{tr!("mfa.title")}</h4>
                <p class="text-muted">{move || match method.get() {
                    "totp" => tr!("mfa.challenge"),
                    "email" => tr!("mfa.challenge_email"),
                    _ => tr!("mfa.challenge_recovery"),
                }}</p>
                <ErrorLine message=error />
                <Show when=move || note.with(Option::is_some)>
                    <p class="text-muted">{move || note.get().unwrap_or_default()}</p>
                </Show>
                <div class="field">
                    <input class="input" id="mfa-code" name="code" required placeholder=" " autofocus
                        autocomplete="one-time-code" autocapitalize="none" spellcheck="false"
                        inputmode=move || if method.get() == "recovery" { "text" } else { "numeric" }
                        bind:value=code />
                    <label for="mfa-code">{move || if method.get() == "recovery" { tr!("mfa.recovery_code") } else { tr!("mfa.code") }}</label>
                </div>
                <button class="btn btn-primary" type="submit" disabled=move || busy.get()>{tr!("mfa.verify")}</button>
            </form>
            <div class="login-alternatives">
                <Show when=move || challenge.totp && method.get() != "totp">
                    <button class="btn btn-link" on:click=move |_| method.set("totp")>{tr!("mfa.use_app")}</button>
                </Show>
                <Show when=move || challenge.email>
                    <button class="btn btn-link" disabled=move || busy.get() on:click=move |_| email_code()>
                        {move || if method.get() == "email" && note.with(Option::is_some) { tr!("mfa.resend") } else { tr!("mfa.use_email") }}
                    </button>
                </Show>
                <Show when=move || method.get() != "recovery">
                    <button class="btn btn-link" on:click=move |_| method.set("recovery")>{tr!("mfa.use_recovery")}</button>
                </Show>
                <button class="btn btn-link text-muted" on:click=cancel>{tr!("mfa.cancel")}</button>
            </div>
        </div>
    }
}
