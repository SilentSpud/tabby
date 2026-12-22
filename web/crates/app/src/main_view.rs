//! `/`: the terminal iframe and the warnings (Angular's `MainComponent`). The rail's controls live in the terminal's
//! Tabby Web settings tab now (bridge host actions); the page shows them itself only while there is no terminal.
use leptos::prelude::*;

use crate::api::{self, types::SessionState};
use crate::browser;
use crate::dialogs::{config::ConfigDialog, settings::SettingsDialog, upgrade::UpgradeDialog};
use crate::state::AppCtx;
use crate::ui::{ErrorLine, Icon, Nf};

const VERSIONS_HELP: &str = "https://github.com/SilentSpud/tabby/tree/main/web#building-the-tabby-app";

#[component]
pub fn MainView() -> impl IntoView {
    let state = Resource::new_blocking(|| (), |_| api::get_session_state());
    view! {
        <Suspense>
            {move || Suspend::new(async move {
                match state.await {
                    Ok(s) => view! { <Main state=s /> }.into_any(),
                    Err(e) => view! { <LoadError message=api::error_text(&e) /> }.into_any(),
                }
            })}
        </Suspense>
    }
}

#[component]
fn LoadError(message: String) -> impl IntoView {
    view! {
        <div class="center-page">
            <div class="center-box">
                <h3>{tr!("main.load_error")}</h3>
                <p class="text-muted">{message}</p>
                <a class="btn btn-secondary" href="/" rel="external">{tr!("main.try_again")}</a>
            </div>
        </div>
    }
}

#[component]
fn Main(state: SessionState) -> impl IntoView {
    let ctx = AppCtx::new(state);
    provide_context(ctx);
    // `?kiosk`: only the terminal, no page notices (Eugeny/tabby-web#92)
    let kiosk = leptos_router::hooks::use_query_map().with_untracked(|q| q.get("kiosk").is_some());
    let config_open = RwSignal::new(false);
    let settings_open = RwSignal::new(false);
    let upgrade_open = RwSignal::new(false);
    let iframe = NodeRef::<leptos::html::Iframe>::new();

    terminal_effect(ctx, iframe, kiosk);
    #[cfg(feature = "hydrate")]
    register_bridge(ctx, upgrade_open, config_open, settings_open);

    let logged_in = move || ctx.logged_in();
    let is_staff = move || ctx.user.with(|u| u.as_ref().is_some_and(|u| u.is_staff));
    let no_versions = move || ctx.versions.with(Vec::is_empty);
    // Same condition terminal_effect loads on, but readable during SSR so the bar doesn't flash
    let has_terminal = move || ctx.active_config().is_some() && ctx.version.with(Option::is_some);

    view! {
        <div class="main">
            <div class="main-terminal">
                // Without a terminal nothing else offers these
                <Show when=move || !has_terminal()>
                    <nav class="main-bar">
                        <img class="main-logo" src="/logo.svg" alt="Tabby" />
                        <div class="main-bar-spacer"></div>
                        <Show when=is_staff>
                            <a class="main-bar-btn" href="/admin" rel="external" title=tr!("main.admin")>
                                <Nf i=Icon::Shield class="nf-lg" />
                            </a>
                        </Show>
                        <button class="main-bar-btn" title=tr!("main.manage_configs") on:click=move |_| config_open.set(true)>
                            <Nf i=Icon::File class="nf-lg" />
                        </button>
                        <Show
                            when=logged_in
                            fallback=|| {
                                view! {
                                    <a class="main-bar-btn" href="/login" rel="external" title=tr!("main.log_in")>
                                        <Nf i=Icon::SignIn class="nf-lg" />
                                    </a>
                                }
                            }
                        >
                            <button class="main-bar-btn" title=tr!("main.settings") on:click=move |_| settings_open.set(true)>
                                <Nf i=Icon::Gear class="nf-lg" />
                            </button>
                            <button class="main-bar-btn" title=tr!("main.log_out") on:click=|_| browser::logout()>
                                <Nf i=Icon::SignOut class="nf-lg" />
                            </button>
                        </Show>
                    </nav>
                </Show>
                // Serial profiles (Web Serial) and Ctrl+Shift+V; a cross-origin frame (APP_ORIGIN) gets neither by default
                <iframe
                    node_ref=iframe
                    class="main-frame"
                    title="Tabby"
                    allow="serial; clipboard-read"
                    hidden=move || !ctx.show_app.get()
                ></iframe>
                <ErrorLine message=ctx.error />
                // F2: versions, not configs
                <Show when=no_versions>
                    <div class="alert alert-warning">
                        <Nf i=Icon::Warning />
                        <div>
                            {crate::i18n::before(&tr!("main.no_app"), "link")}
                            <a href=VERSIONS_HELP target="_blank" rel="noopener">{tr!("main.no_app_link")}</a>
                            {crate::i18n::after(&tr!("main.no_app"), "link")}
                        </div>
                    </div>
                </Show>
                <Show when=move || ctx.missing.with(Option::is_some)>
                    <div class="alert alert-warning">
                        <Nf i=Icon::Warning />
                        <div>
                            {crate::i18n::before(&tr!("main.missing_version"), "version")} {move || ctx.missing.get().unwrap_or_default()} {crate::i18n::after(&tr!("main.missing_version"), "version")}
                        </div>
                    </div>
                </Show>
                <Show when=move || ctx.show_app.get() && !logged_in() && !kiosk>
                    <div class="alert alert-warning">
                        <Nf i=Icon::Save />
                        <div>{crate::i18n::before(&tr!("main.save_hint"), "link")} <a href="/login" rel="external">{tr!("main.save_hint_link")}</a> {crate::i18n::after(&tr!("main.save_hint"), "link")}</div>
                    </div>
                </Show>
            </div>
            <ConfigDialog open=config_open />
            <SettingsDialog open=settings_open />
            <UpgradeDialog open=upgrade_open />
        </div>
    }
}

/// Points the iframe at the active config and version whenever either changes. Browser only.
fn terminal_effect(ctx: AppCtx, iframe: NodeRef<leptos::html::Iframe>, kiosk: bool) {
    #[cfg(feature = "hydrate")]
    Effect::new(move |_| {
        use crate::bridge;
        ctx.reload.track();
        let (Some(el), Some(config), Some(version)) = (iframe.get(), ctx.active_config(), ctx.version.get()) else {
            if iframe.get().is_some() {
                ctx.show_app.set(false);
                bridge::unload();
            }
            return;
        };
        let user = ctx.user.get_untracked();
        let gateway = user.as_ref().and_then(|u| {
            u.custom_connection_gateway
                .clone()
                .filter(|g| !g.is_empty())
                .map(|g| (g, u.custom_connection_gateway_token.clone().unwrap_or_default()))
        });
        bridge::load(
            el,
            bridge::Load {
                config_id: config.id,
                temporary: config.is_temporary(),
                version: version.version.clone(),
                gateway,
                connection_limit: ctx.limit.get_untracked(),
                kiosk,
            },
        );
        ctx.show_app.set(true);
        ctx.record_selection(config.id, version.version);
    });
    #[cfg(not(feature = "hydrate"))]
    let _ = (ctx, iframe, kiosk);
}

/// The bridge's callbacks: socket list, connection limit, failed saves, and the page controls the terminal offers.
#[cfg(feature = "hydrate")]
fn register_bridge(
    ctx: AppCtx,
    upgrade_open: RwSignal<bool>,
    config_open: RwSignal<bool>,
    settings_open: RwSignal<bool>,
) {
    use crate::bridge;
    use crate::dialogs::upgrade::{SKIP_ACTIVE, UpgradeAnswer};

    let answer = UpgradeAnswer::provide();
    bridge::register(
        move |list| ctx.sockets.set(list),
        move || {
            let (promise, resolve) = bridge::deferred();
            if browser::flag(true, SKIP_ACTIVE) {
                let _ = resolve.call1(&wasm_bindgen::JsValue::NULL, &wasm_bindgen::JsValue::TRUE);
            } else {
                answer.set(resolve);
                upgrade_open.set(true);
            }
            promise
        },
        move |message| ctx.error.set(Some(tr!("main.save_failed", message = message))),
        move |action| match action.as_str() {
            "configs" => config_open.set(true),
            "settings" => settings_open.set(true),
            "admin" => browser::go_after_flush("/admin"),
            "login" => browser::go_after_flush("/login"),
            "logout" => browser::logout(),
            _ => {}
        },
    );
    Effect::new(move |_| {
        let mut actions = vec!["configs"];
        if ctx.user.with(|u| u.as_ref().is_some_and(|u| u.is_staff)) {
            actions.push("admin");
        }
        if ctx.logged_in() {
            actions.extend(["settings", "logout"]);
        } else {
            actions.push("login");
        }
        bridge::set_host_actions(&actions);
    });
}
