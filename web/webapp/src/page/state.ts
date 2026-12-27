// The main view's state, and what its dialogs do to it.
import { createContext, createMemo, createSignal, flush, useContext } from 'solid-js'
import type { Bridge, SocketInfo } from '../../../bridge/src/bridge'
import * as api from './api'
import { defaultConfig, newTemporary, resolveVersion, temporaryCopy } from './logic'
import type { Config, SessionState, Version } from './types'

/** `/bridge/bridge.js` (bridge/README.md), which the shell loads before this script */
export const bridge = (): Bridge | undefined => window.tabbyBridge

export type MainState = ReturnType<typeof createMainState>
export const MainContext = createContext<MainState>()
export const useMain = () => useContext(MainContext)

export function createMainState (initial: SessionState) {
    const { versions, connection_limit: limit, upgrade_offers: offers, github_login: githubLogin, password_login: passwordLogin } = initial
    const initialConfigs = !initial.user && versions.length ? [newTemporary([], versions[0].version)] : initial.configs
    const initialActive = defaultConfig(initialConfigs, initial.user?.active_config ?? null)
    const choice = resolveVersion(initialConfigs.find(c => c.id === initialActive), versions)

    const [user, setUser] = createSignal(initial.user)
    const [configs, setConfigs] = createSignal(initialConfigs)
    const [active, setActive] = createSignal(initialActive)
    const [version, setVersion] = createSignal(choice.version)
    /** F1: the active config's own version, when the server no longer has it */
    const [missing, setMissing] = createSignal(choice.missing)
    const [links, setLinks] = createSignal(initial.links)
    const [sockets, setSockets] = createSignal<SocketInfo[]>([])
    const [error, setError] = createSignal<string | null>(null)
    /** Bumped to load the terminal again with the same config, e.g. for a new gateway */
    const [reloads, setReloads] = createSignal(0)

    const activeConfig = createMemo(() => configs().find(c => c.id === active()))
    const loggedIn = () => user() !== null
    const fail = (e: unknown) => setError(api.errorText(e))
    const add = (config: Config) => setConfigs(list => [...list, config])

    /** Switches config: the old one's pending save goes first (F12), then its version is picked (F1). */
    async function select (id: number) {
        await bridge()?.flush()
        flush()
        const config = configs().find(c => c.id === id)
        if (config) {
            const next = resolveVersion(config, versions)
            setMissing(next.missing)
            setVersion(next.version)
            setActive(id)
        }
    }

    /** Recorded for the config once the terminal loads */
    async function selectVersion (next: Version) {
        await bridge()?.flush()
        setMissing(null)
        setVersion(next)
    }

    /** Records the config and version the terminal now runs */
    async function recordSelection (id: number, running: string) {
        const recorded = configs().some(c => c.id === id && c.last_used_with_version === running) && user()?.active_config === id
        if (id < 0 || !loggedIn() || recorded) {
            return
        }
        try {
            const saved = await api.selectConfig(id, running)
            setConfigs(list => list.map(c => c.id === saved.id ? saved : c))
            setUser(u => u && { ...u, active_config: id })
        } catch (e) {
            fail(e)
        }
    }

    async function create () {
        try {
            const wanted = (version() ?? versions[0])?.version ?? null
            const config = loggedIn() ? await api.createConfig(wanted) : newTemporary(configs(), wanted)
            add(config)
            await select(config.id)
        } catch (e) {
            fail(e)
        }
    }

    /** The copy is listed but not selected */
    async function duplicate () {
        const source = activeConfig()
        if (!source) {
            return
        }
        // The copy is made from saved content, so pending edits go first
        await bridge()?.flush()
        if (!loggedIn()) {
            const copy = temporaryCopy(source, configs())
            bridge()?.copyTemporaryConfig(source.id, copy.id)
            return void add(copy)
        }
        try {
            add(await api.duplicateConfig(source.id))
        } catch (e) {
            fail(e)
        }
    }

    /** F3/F4: only after an in-app confirm; falls back to another config or a fresh one. */
    async function remove (id: number) {
        try {
            if (loggedIn() && id >= 0) {
                await api.deleteConfig(id)
            }
        } catch (e) {
            return void fail(e)
        }
        const remaining = configs().filter(c => c.id !== id)
        setConfigs(remaining)
        flush()
        const next = defaultConfig(remaining, null)
        if (next !== null) {
            await select(next)
        } else if (versions.length) {
            await create()
        } else {
            setActive(null)
            setVersion(null)
            setMissing(null)
        }
    }

    return {
        versions, limit, offers, githubLogin, passwordLogin,
        user, setUser, loggedIn, configs, active, activeConfig, version, missing, links, setLinks, sockets, setSockets, error, setError,
        reloads, reload: () => setReloads(n => n + 1),
        select, selectVersion, recordSelection, create, duplicate, remove,
    }
}
