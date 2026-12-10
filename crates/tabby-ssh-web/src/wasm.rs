//! The JavaScript API (wasm-bindgen). The page's side is `webapp/src/platform/ssh/` in
//! tabby-web: it turns the shim's IPC calls into [`SshWasm::invoke`] and its `Channel`s into
//! callback ids for `emit`.

use std::rc::Rc;

use futures::future::LocalBoxFuture;
use js_sys::{Function, Object, Promise, Reflect, Uint8Array};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{JsFuture, future_to_promise};

use crate::client::{Host, Reply, WebSsh};
use crate::error::{Error, Result};
use crate::rt;
use crate::tunnel::BoxedDuplex;

/// Bytes buffered between the page's socket and russh in each direction.
const SOCKET_BUFFER: usize = 256 * 1024;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(message: &str);
}

fn js_error(e: Error) -> JsValue {
    let o = Object::new();
    let _ = Reflect::set(&o, &"kind".into(), &e.kind.into());
    let _ = Reflect::set(&o, &"message".into(), &e.message.into());
    o.into()
}

fn from_js(e: JsValue) -> Error {
    let message = Reflect::get(&e, &"message".into())
        .ok()
        .and_then(|m| m.as_string())
        .or_else(|| e.as_string())
        .unwrap_or_else(|| format!("{e:?}"));
    Error::new("io", message)
}

struct JsHost {
    emit: Function,
    open_socket: Function,
}

impl Host for JsHost {
    fn emit_json(&self, callback: u32, message: serde_json::Value) {
        let _ = self.emit.call2(
            &JsValue::NULL,
            &callback.into(),
            &message.to_string().into(),
        );
    }

    fn emit_bytes(&self, callback: u32, bytes: Vec<u8>) {
        let _ = self.emit.call2(
            &JsValue::NULL,
            &callback.into(),
            &Uint8Array::from(&bytes[..]).into(),
        );
    }

    fn open_socket(&self, host: String, port: u16) -> LocalBoxFuture<'static, Result<BoxedDuplex>> {
        let open = self.open_socket.clone();
        Box::pin(async move {
            let (tx, rx) = mpsc::unbounded_channel();
            let sink = SocketSink { tx };
            let promise = open
                .call3(&JsValue::NULL, &host.into(), &port.into(), &sink.into())
                .map_err(from_js)?;
            let socket = JsFuture::from(Promise::resolve(&promise))
                .await
                .map_err(from_js)?;
            let method = |name: &str| -> Result<Function> {
                Reflect::get(&socket, &name.into())
                    .ok()
                    .and_then(|f| f.dyn_into::<Function>().ok())
                    .ok_or_else(|| Error::invalid(format!("the socket has no {name}()")))
            };
            Ok(pipe(socket.clone(), method("write")?, method("close")?, rx))
        })
    }
}

/// Connects russh's end of an in-memory duplex to the page's socket.
fn pipe(
    socket: JsValue,
    write: Function,
    close: Function,
    mut incoming: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
) -> BoxedDuplex {
    let (ours, theirs) = tokio::io::duplex(SOCKET_BUFFER);
    let (mut read, mut write_half) = tokio::io::split(theirs);
    let socket_out = socket.clone();
    rt::spawn(async move {
        let mut buf = vec![0u8; 32 * 1024];
        loop {
            match read.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let _ = write.call1(&socket_out, &Uint8Array::from(&buf[..n]).into());
                }
            }
        }
        let _ = close.call0(&socket_out);
    });
    rt::spawn(async move {
        while let Some(Some(data)) = incoming.recv().await {
            if write_half.write_all(&data).await.is_err() {
                break;
            }
        }
        let _ = write_half.shutdown().await;
    });
    Box::new(ours)
}

/// Where the page delivers what arrives on a socket opened by `openSocket`.
#[wasm_bindgen]
pub struct SocketSink {
    tx: mpsc::UnboundedSender<Option<Vec<u8>>>,
}

#[wasm_bindgen]
impl SocketSink {
    pub fn data(&self, bytes: Vec<u8>) {
        let _ = self.tx.send(Some(bytes));
    }

    /// The socket closed; russh sees end of stream.
    pub fn end(&self) {
        let _ = self.tx.send(None);
    }
}

#[wasm_bindgen]
pub struct SshWasm {
    inner: Rc<WebSsh>,
}

#[wasm_bindgen]
impl SshWasm {
    /// `emit(callbackId, message)`: `message` is JSON text, or a `Uint8Array` of channel output.
    /// `openSocket(host, port, sink)` resolves to `{ write(bytes), close() }` once connected
    /// and feeds what arrives into `sink`.
    #[wasm_bindgen(constructor)]
    pub fn new(emit: Function, open_socket: Function) -> SshWasm {
        std::panic::set_hook(Box::new(|info| {
            console_error(&format!("tabby-ssh-web: {info}"))
        }));
        SshWasm {
            inner: WebSsh::new(Rc::new(JsHost { emit, open_socket })),
        }
    }

    /// Runs a command; `args` is JSON. Resolves to JSON text, or a `Uint8Array` for byte
    /// results; rejects with `{ kind, message }`.
    pub fn invoke(&self, cmd: String, args: String, body: Option<Vec<u8>>) -> Promise {
        let inner = self.inner.clone();
        future_to_promise(async move {
            let args = if args.is_empty() {
                serde_json::Value::Null
            } else {
                serde_json::from_str(&args).map_err(|e| js_error(e.into()))?
            };
            match inner.invoke(&cmd, args, body).await.map_err(js_error)? {
                Reply::Json(v) => Ok(v.to_string().into()),
                Reply::Bytes(b) => Ok(Uint8Array::from(&b[..]).into()),
            }
        })
    }
}
