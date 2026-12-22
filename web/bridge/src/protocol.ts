import type { Emitter } from './emitter'

// iframe → page, then page → iframe once `__connector__` is set on the iframe's window.
export const REQUEST_CONNECTOR = 'request-connector'
export const CONNECTOR_READY = 'connector-ready'

export interface SocketOptions {
  host: string
  port: number
}

// What the app's web platform (webapp/src/platform/backend.ts) calls on the object `createSocket()` returns.
export interface TabbySocket {
  connect$: Emitter<void>
  data$: Emitter<Uint8Array>
  error$: Emitter<Error>
  close$: Emitter<void>
  connect: (options: SocketOptions) => Promise<void>
  write: (chunk: Uint8Array) => void
  close: (error?: Error) => void
}

// The page's own controls, which the terminal's Tabby Web settings tab offers in place of the old rail.
export const HOST_ACTIONS = ['configs', 'settings', 'admin', 'login', 'logout'] as const
export type HostAction = typeof HOST_ACTIONS[number]

export function isHostAction (x: unknown): x is HostAction {
  return (HOST_ACTIONS as readonly unknown[]).includes(x)
}

// A connection profile the server's administrators share with the caller's roles.
export interface SharedProfile {
  id: string
  type: string
  name: string
  options: Record<string, unknown>
}

// `window.__connector__` inside the terminal iframe.
export interface TabbyConnector {
  loadConfig: () => Promise<string>
  saveConfig: (content: string) => Promise<void>
  getAppVersion: () => string
  createSocket: () => TabbySocket
  getHostActions: () => Promise<HostAction[]>
  runHostAction: (action: HostAction) => Promise<void>
  getSharedProfiles: () => Promise<SharedProfile[]>
}

// JSON text frames on the connection gateway's WebSocket; binary frames are the raw stream.
export type ServiceMessage =
  | { _: 'hello' }
  | { _: 'hello', version: 1, auth_token: string }
  | { _: 'ready' }
  | { _: 'connect', host: string, port: number }
  | { _: 'connected' }
  | { _: 'error', details?: string }
  | { _: string, [k: string]: unknown }
