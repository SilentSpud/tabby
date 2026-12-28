//! Composable command registration.
//!
//! Tauri accepts exactly one invoke handler, and `tauri::generate_handler!` needs every command
//! listed in one place. So that each crate can own its command list and the app registers a
//! crate with a single line, every crate exposes
//!
//! ```ignore
//! pub fn command_set<R: tauri::Runtime>() -> tabby_stream::CommandSet<R> {
//!     tabby_stream::command_set!(commands; ssh_connect, ssh_disconnect, sftp_open)
//! }
//! ```
//!
//! and the app combines them with [`CommandRouter`]:
//!
//! ```ignore
//! let router = CommandRouter::new()
//!     .with(tabby_stream::command_set())
//!     .with(tabby_ssh::command_set());
//! builder.invoke_handler(router.into_handler())
//! ```

use std::collections::HashMap;
use std::sync::Arc;
use tauri::ipc::Invoke;
use tauri::Runtime;

type Handler<R> = Arc<dyn Fn(Invoke<R>) -> bool + Send + Sync + 'static>;

/// A crate's commands: their names plus the handler `tauri::generate_handler!` produced.
pub struct CommandSet<R: Runtime> {
    pub names: Vec<&'static str>,
    pub handler: Handler<R>,
}

impl<R: Runtime> CommandSet<R> {
    /// Pairs command names with their handler; [`command_set!`](crate::command_set!) does this.
    pub fn new<F>(names: &[&'static str], handler: F) -> Self
    where
        F: Fn(Invoke<R>) -> bool + Send + Sync + 'static,
    {
        Self {
            names: names.to_vec(),
            handler: Arc::new(handler),
        }
    }
}

/// Build a [`CommandSet`] from a module path and command function names:
/// `command_set!(crate::commands; pty_spawn, pty_get_cwd)`.
#[macro_export]
macro_rules! command_set {
    ($($module:ident)::+ ; $($cmd:ident),+ $(,)?) => {
        $crate::CommandSet::new(
            &[$(stringify!($cmd)),+],
            $crate::__command_set_handler!(@acc [$($module)::+] [] $($cmd),+),
        )
    };
}

/// Implementation detail of [`command_set!`]: prefixes every command with the module path.
#[doc(hidden)]
#[macro_export]
macro_rules! __command_set_handler {
    (@acc [$($p:tt)*] [$($done:tt)*] $cmd:ident $(, $rest:ident)*) => {
        $crate::__command_set_handler!(@acc [$($p)*] [$($done)* $($p)* :: $cmd,] $($rest),*)
    };
    (@acc [$($p:tt)*] [$($done:tt)*]) => {
        ::tauri::generate_handler![$($done)*]
    };
}

/// Dispatches invocations to the [`CommandSet`] that owns the command name.
pub struct CommandRouter<R: Runtime> {
    routes: HashMap<&'static str, Handler<R>>,
}

impl<R: Runtime> Default for CommandRouter<R> {
    fn default() -> Self {
        Self::new()
    }
}

impl<R: Runtime> CommandRouter<R> {
    /// A router with no commands.
    pub fn new() -> Self {
        Self {
            routes: HashMap::new(),
        }
    }

    /// Add a crate's commands. Panics on a duplicate command name, which is a programming
    /// error that should fail at startup rather than shadow a command.
    pub fn with(mut self, set: CommandSet<R>) -> Self {
        for name in set.names {
            let previous = self.routes.insert(name, set.handler.clone());
            assert!(previous.is_none(), "command `{name}` registered twice");
        }
        self
    }

    /// Whether a command of this name is registered.
    pub fn contains(&self, name: &str) -> bool {
        self.routes.contains_key(name)
    }

    /// Registered command names, sorted.
    pub fn names(&self) -> Vec<&'static str> {
        let mut names: Vec<_> = self.routes.keys().copied().collect();
        names.sort_unstable();
        names
    }

    /// The function to pass to `tauri::Builder::invoke_handler`.
    pub fn into_handler(self) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
        let routes = self.routes;
        move |invoke: Invoke<R>| {
            let name = invoke.message.command();
            match routes.get(name) {
                Some(handler) => handler(invoke),
                None => false,
            }
        }
    }
}
