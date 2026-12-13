//! `/`: the rail, the warnings and the terminal iframe (Angular's `MainComponent`).
use leptos::prelude::*;
use leptos_router::hooks::use_query_map;

use crate::api::{self, types::SessionState};
use crate::browser;
use crate::dialogs::{config::ConfigDialog, settings::SettingsDialog, upgrade::UpgradeDialog};
use crate::state::AppCtx;
use crate::ui::{ErrorLine, Icon, Nf};

const VERSIONS_HELP: &str = "https://github.com/SilentSpud/tabby-web#building-the-tabby-app";
/// localStorage key remembering a collapsed rail.
const RAIL_HIDDEN: &str = "tabby-rail-hidden";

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
    let config_open = RwSignal::new(false);
    let settings_open = RwSignal::new(false);
    let upgrade_open = RwSignal::new(false);
    let iframe = NodeRef::<leptos::html::Iframe>::new();

    terminal_effect(ctx, iframe);
    #[cfg(feature = "hydrate")]
    register_bridge(ctx, upgrade_open);

    let logged_in = move || ctx.logged_in();
    let is_staff = move || ctx.user.with(|u| u.as_ref().is_some_and(|u| u.is_staff));
    let no_versions = move || ctx.versions.with(Vec::is_empty);
    let rail = Rail::new();

    view! {
        <div class="main" class:main-rail-hidden=move || rail.hidden()>
            <nav class="main-rail">
                <img class="main-logo" src="/logo.svg" alt="Tabby" />
                <button class="main-rail-btn main-rail-collapse" title=tr!("main.hide_rail") on:click=move |_| rail.hide()>
                    <Nf i=Icon::ChevronLeft />
                </button>
                <div class="main-rail-spacer"></div>
                <Show when=is_staff>
                    <a class="main-rail-btn" href="/admin" rel="external" title=tr!("main.admin")>
                        <Nf i=Icon::Shield class="nf-lg" />
                    </a>
                </Show>
                <button class="main-rail-btn" title=tr!("main.manage_configs") on:click=move |_| config_open.set(true)>
                    <Nf i=Icon::File class="nf-lg" />
                </button>
                <Show
                    when=logged_in
                    fallback=|| {
                        view! {
                            <a class="main-rail-btn main-rail-gap" href="/login" rel="external" title=tr!("main.log_in")>
                                <Nf i=Icon::SignIn class="nf-lg" />
                            </a>
                        }
                    }
                >
                    <button class="main-rail-btn" title=tr!("main.settings") on:click=move |_| settings_open.set(true)>
                        <Nf i=Icon::Gear class="nf-lg" />
                    </button>
                    <button class="main-rail-btn main-rail-gap" title=tr!("main.log_out") on:click=|_| browser::logout()>
                        <Nf i=Icon::SignOut class="nf-lg" />
                    </button>
                </Show>
            </nav>
            <div class="main-terminal">
                // A thin tab on the left edge, so a hidden rail can't lock anyone out of settings and logout
                <Show when=move || rail.hidden()>
                    <button class="main-rail-peek" title=tr!("main.show_rail") on:click=move |_| rail.show()>
                        <Nf i=Icon::ChevronRight />
                    </button>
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
                <Show when=move || ctx.show_app.get() && !logged_in()>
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

/// Whether the rail shows: `?kiosk=1` hides it for this page view only, the collapse button for this browser.
#[derive(Clone, Copy)]
struct Rail {
    kiosk: bool,
    /// Kiosk mode only: shown through the peek tab.
    revealed: RwSignal<bool>,
    collapsed: RwSignal<bool>,
}

impl Rail {
    fn new() -> Self {
        let kiosk = use_query_map().with_untracked(|q| q.get("kiosk").is_some_and(|v| kiosk_value(&v)));
        let collapsed = RwSignal::new(false);
        // localStorage only exists in the browser; reading it after hydration keeps the SSR markup matching
        #[cfg(feature = "hydrate")]
        Effect::new(move |_| collapsed.set(crate::browser::flag(false, RAIL_HIDDEN)));
        Self { kiosk, revealed: RwSignal::new(false), collapsed }
    }

    fn hidden(self) -> bool {
        if self.kiosk { !self.revealed.get() } else { self.collapsed.get() }
    }

    fn hide(self) {
        if self.kiosk {
            self.revealed.set(false);
        } else {
            crate::browser::set_flag(false, RAIL_HIDDEN);
            self.collapsed.set(true);
        }
    }

    fn show(self) {
        if self.kiosk {
            self.revealed.set(true);
        } else {
            crate::browser::clear_flag(false, RAIL_HIDDEN);
            self.collapsed.set(false);
        }
    }
}

fn kiosk_value(v: &str) -> bool {
    !matches!(v.to_ascii_lowercase().as_str(), "0" | "false" | "no" | "off")
}

/// Points the iframe at the active config and version whenever either changes. Browser only.
fn terminal_effect(ctx: AppCtx, iframe: NodeRef<leptos::html::Iframe>) {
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
            },
        );
        ctx.show_app.set(true);
        ctx.record_selection(config.id, version.version);
    });
    #[cfg(not(feature = "hydrate"))]
    let _ = (ctx, iframe);
}

/// The bridge's callbacks: socket list, connection limit, failed saves.
#[cfg(feature = "hydrate")]
fn register_bridge(ctx: AppCtx, upgrade_open: RwSignal<bool>) {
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
    );
}
