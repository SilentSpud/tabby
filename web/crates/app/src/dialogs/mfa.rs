//! The settings dialog's two-step login section: an authenticator app, email codes, recovery codes.
use leptos::prelude::*;
use leptos::task::spawn_local;

use crate::api::{self, types::MfaState, types::TotpSetup};
use crate::browser;
use crate::ui::{ErrorLine, Icon, Nf};

/// What a current code is being asked for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Guarded {
    DisableTotp,
    DisableEmail,
    Regenerate,
}

#[component]
pub fn MfaSection() -> impl IntoView {
    let status = RwSignal::new(None::<MfaState>);
    let error = RwSignal::new(None::<String>);
    let setup = RwSignal::new(None::<TotpSetup>);
    let email_pending = RwSignal::new(false);
    let code = RwSignal::new(String::new());
    let codes = RwSignal::new(None::<Vec<String>>);
    let guarded = RwSignal::new(None::<Guarded>);
    let method = RwSignal::new("totp");
    let busy = RwSignal::new(false);

    let load = move || {
        spawn_local(async move {
            match api::mfa_settings().await {
                Ok(s) => status.set(Some(s)),
                Err(e) => error.set(Some(api::error_text(&e))),
            }
        })
    };
    load();
    // Runs a call, shows its error, reloads the status after
    let act = move |f: std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), ServerFnError>>>>| {
        busy.set(true);
        spawn_local(async move {
            let res = f.await;
            busy.set(false);
            match res {
                Ok(()) => {
                    error.set(None);
                    code.set(String::new());
                    load();
                }
                Err(e) => error.set(Some(api::error_text(&e))),
            }
        });
    };
    let show_codes = move |c: Option<Vec<String>>| {
        if c.is_some() {
            codes.set(c);
        }
    };

    let add_app = move |_| {
        act(Box::pin(async move {
            setup.set(Some(api::mfa_begin_totp().await?));
            Ok(())
        }))
    };
    let confirm_app = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        act(Box::pin(async move {
            show_codes(api::mfa_confirm_totp(code.get_untracked()).await?);
            setup.set(None);
            Ok(())
        }))
    };
    let add_email = move |_| {
        act(Box::pin(async move {
            api::mfa_begin_email().await?;
            email_pending.set(true);
            Ok(())
        }))
    };
    let confirm_email = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        act(Box::pin(async move {
            show_codes(api::mfa_confirm_email(code.get_untracked()).await?);
            email_pending.set(false);
            Ok(())
        }))
    };
    let ask = move |what: Guarded| {
        let s = status.get_untracked().unwrap_or_default();
        method.set(if s.totp {
            "totp"
        } else if s.email {
            "email"
        } else {
            "recovery"
        });
        code.set(String::new());
        guarded.set(Some(what));
    };
    let send_code = move |_| {
        act(Box::pin(async move {
            api::mfa_send_code().await?;
            method.set("email");
            Ok(())
        }))
    };
    let run_guarded = move |ev: leptos::ev::SubmitEvent| {
        ev.prevent_default();
        let Some(what) = guarded.get_untracked() else { return };
        let (m, c) = (method.get_untracked().to_owned(), code.get_untracked());
        act(Box::pin(async move {
            match what {
                Guarded::DisableTotp => drop(api::mfa_disable("totp".into(), m, c).await?),
                Guarded::DisableEmail => drop(api::mfa_disable("email".into(), m, c).await?),
                Guarded::Regenerate => codes.set(Some(api::mfa_regenerate_recovery(m, c).await?)),
            }
            guarded.set(None);
            Ok(())
        }))
    };

    view! {
        <section class="mb-3 mt-4">
            <h5>{tr!("mfa.title")}</h5>
            <small class="text-muted d-block mb-2">{tr!("mfa.intro")}</small>
            <Show when=move || codes.with(Option::is_some)>
                <div class="alert alert-warning dlg-confirm">
                    <Nf i=Icon::Warning />
                    <div class="grow">
                        <div>{tr!("mfa.recovery_save")}</div>
                        <pre class="mono">{move || codes.get().unwrap_or_default().join("\n")}</pre>
                    </div>
                    <button class="btn btn-dark btn-sm" title=tr!("settings.copy")
                        on:click=move |_| browser::copy_to_clipboard(codes.get_untracked().unwrap_or_default().join("\n"))>
                        <Nf i=Icon::Copy />
                    </button>
                    <button class="btn btn-secondary btn-sm" on:click=move |_| codes.set(None)>{tr!("mfa.recovery_done")}</button>
                </div>
            </Show>
            {move || status.get().map(|s| view! {
                <div class="row">
                    <span class="grow"><Nf i=Icon::Key />" "{tr!("mfa.app")}</span>
                    {if s.totp {
                        view! {
                            <span class="text-muted">{tr!("mfa.app_on")}</span>
                            <button class="btn btn-secondary btn-sm" on:click=move |_| ask(Guarded::DisableTotp)>{tr!("mfa.turn_off")}</button>
                        }.into_any()
                    } else {
                        view! { <button class="btn btn-dark btn-sm" disabled=move || busy.get() on:click=add_app>{tr!("mfa.app_add")}</button> }.into_any()
                    }}
                </div>
                <div class="row mt-2">
                    <span class="grow"><Nf i=Icon::Shield />" "{tr!("mfa.email")}</span>
                    {match (s.email, s.email_available) {
                        (true, _) => view! {
                            <span class="text-muted">{tr!("mfa.app_on")}</span>
                            <button class="btn btn-secondary btn-sm" on:click=move |_| ask(Guarded::DisableEmail)>{tr!("mfa.turn_off")}</button>
                        }.into_any(),
                        (false, true) => view! {
                            <button class="btn btn-dark btn-sm" disabled=move || busy.get() on:click=add_email>{tr!("mfa.turn_on")}</button>
                        }.into_any(),
                        (false, false) => view! { <small class="text-muted">{tr!("mfa.email_unavailable")}</small> }.into_any(),
                    }}
                </div>
                {(s.totp || s.email).then(|| view! {
                    <div class="row mt-2">
                        <span class="grow">{tr!("mfa.recovery")}" "<small class="text-muted">{tr!("mfa.recovery_left", n = s.recovery_left)}</small></span>
                        <button class="btn btn-secondary btn-sm" on:click=move |_| ask(Guarded::Regenerate)>
                            <Nf i=Icon::Rotate /><span>{tr!("mfa.recovery_new")}</span>
                        </button>
                    </div>
                })}
            })}
            // The QR code would push it out of view, so that form shows its own
            <Show when=move || setup.with(Option::is_none)><ErrorLine message=error /></Show>
            <Show when=move || setup.with(Option::is_some)>
                <form class="mt-2" on:submit=confirm_app>
                    <small class="text-muted d-block">{tr!("mfa.app_scan")}</small>
                    // Server-made SVG of the otpauth URL; nothing a user typed goes into its markup
                    <div class="mfa-qr" inner_html=move || setup.with(|s| s.as_ref().map(|s| s.qr_svg.clone()).unwrap_or_default()) />
                    <small class="text-muted d-block mono">
                        {move || tr!("mfa.app_key", key = setup.with(|s| s.as_ref().map(|s| s.secret.clone()).unwrap_or_default()))}
                    </small>
                    <ErrorLine message=error />
                    <CodeField code numeric=true />
                    <button class="btn btn-primary btn-sm" type="submit" disabled=move || busy.get()>{tr!("mfa.confirm")}</button>
                    <button class="btn btn-secondary btn-sm" type="button" on:click=move |_| setup.set(None)>{tr!("common.cancel")}</button>
                </form>
            </Show>
            <Show when=move || email_pending.get()>
                <form class="mt-2" on:submit=confirm_email>
                    <small class="text-muted d-block">{tr!("mfa.email_check")}</small>
                    <CodeField code numeric=true />
                    <button class="btn btn-primary btn-sm" type="submit" disabled=move || busy.get()>{tr!("mfa.confirm")}</button>
                    <button class="btn btn-secondary btn-sm" type="button" on:click=move |_| email_pending.set(false)>{tr!("common.cancel")}</button>
                </form>
            </Show>
            <Show when=move || guarded.with(Option::is_some)>
                <form class="alert alert-warning dlg-confirm" on:submit=run_guarded>
                    <div class="grow">
                        <div>{tr!("mfa.reauth")}</div>
                        <CodeField code numeric=false />
                        <div class="row-wrap">
                            <Show when=move || status.with(|s| s.is_some_and(|s| s.totp)) && method.get() != "totp">
                                <button class="btn btn-link btn-sm" type="button" on:click=move |_| method.set("totp")>{tr!("mfa.use_app")}</button>
                            </Show>
                            <Show when=move || status.with(|s| s.is_some_and(|s| s.email))>
                                <button class="btn btn-link btn-sm" type="button" disabled=move || busy.get() on:click=send_code>{tr!("mfa.use_email")}</button>
                            </Show>
                            <Show when=move || method.get() != "recovery">
                                <button class="btn btn-link btn-sm" type="button" on:click=move |_| method.set("recovery")>{tr!("mfa.use_recovery")}</button>
                            </Show>
                        </div>
                    </div>
                    <button class="btn btn-warning btn-sm" type="submit" disabled=move || busy.get()>{tr!("mfa.confirm")}</button>
                    <button class="btn btn-secondary btn-sm" type="button" on:click=move |_| guarded.set(None)>{tr!("common.cancel")}</button>
                </form>
            </Show>
        </section>
    }
}

#[component]
fn CodeField(code: RwSignal<String>, numeric: bool) -> impl IntoView {
    view! {
        <div class="field mt-2 mb-2">
            <input class="input mono" id="dlg-mfa-code" required placeholder=" " autocomplete="one-time-code"
                autocapitalize="none" spellcheck="false" inputmode=if numeric { "numeric" } else { "text" } bind:value=code />
            <label for="dlg-mfa-code">{tr!("mfa.code")}</label>
        </div>
    }
}
