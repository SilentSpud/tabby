//! Tauri command `plugin:tabby-dragout|drag_out_start`.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Runtime, Window};
use tokio::sync::oneshot;

use crate::{DragMode, DragOutError, DragOutResult, DragOutcome, decode_icon, validate_paths};

#[tauri::command]
async fn drag_out_start<R: Runtime>(
    window: Window<R>,
    paths: Vec<String>,
    icon: Option<String>,
    mode: Option<DragMode>,
) -> Result<DragOutResult, DragOutError> {
    let paths = validate_paths(&paths)?;
    let image = drag::Image::Raw(decode_icon(icon.as_deref())?);
    let options = drag::Options {
        skip_animatation_on_cancel_or_failure: false,
        mode: match mode.unwrap_or_default() {
            DragMode::Copy => drag::DragMode::Copy,
            DragMode::Move => drag::DragMode::Move,
        },
    };

    let (started_tx, started_rx) = oneshot::channel::<Result<(), DragOutError>>();
    let (done_tx, done_rx) = oneshot::channel::<DragOutcome>();
    let done_tx = std::sync::Mutex::new(Some(done_tx));
    let target = window.clone();
    // Native drag APIs must run on the UI thread.
    window.run_on_main_thread(move || {
        #[cfg(any(
            target_os = "linux",
            target_os = "dragonfly",
            target_os = "freebsd",
            target_os = "netbsd",
            target_os = "openbsd"
        ))]
        let handle = target.gtk_window();
        #[cfg(not(any(
            target_os = "linux",
            target_os = "dragonfly",
            target_os = "freebsd",
            target_os = "netbsd",
            target_os = "openbsd"
        )))]
        let handle = tauri::Result::Ok(target.clone());

        let result = match handle {
            Ok(handle) => drag::start_drag(
                &handle,
                drag::DragItem::Files(paths),
                image,
                move |result, _cursor| {
                    let outcome = match result {
                        drag::DragResult::Dropped => DragOutcome::Dropped,
                        drag::DragResult::Cancel => DragOutcome::Cancelled,
                    };
                    if let Some(tx) = done_tx.lock().unwrap().take() {
                        let _ = tx.send(outcome);
                    }
                },
                options,
            )
            .map_err(|e| DragOutError::Drag(e.to_string())),
            Err(e) => Err(e.into()),
        };
        let _ = started_tx.send(result);
    })?;

    started_rx.await.map_err(|_| DragOutError::Drag("the UI thread dropped the request".into()))??;
    // If the platform never reports an outcome the callback is dropped with the drag session,
    // which closes the channel: report that as a cancelled drag rather than hanging.
    let result = done_rx.await.unwrap_or(DragOutcome::Cancelled);
    Ok(DragOutResult { result })
}

/// `.plugin(tabby_dragout::init())`.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tabby-dragout").invoke_handler(tauri::generate_handler![drag_out_start]).build()
}
