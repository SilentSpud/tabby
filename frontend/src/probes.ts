/**
 * Starts the real-app probes (`frontend/scripts/realAppProbes.sh`) whose
 * environment variable is set. The environment is read once, and a probe's
 * module is only loaded when its variable is present.
 */
import { Backend, type Injector } from 'tabby-core'
import { readProbeEnv, type ProbeEnv } from './probeKit'

type ProbeRunner = (injector: Injector, env: ProbeEnv) => Promise<void>

const PROBES: { name: string, envVar: string, load: () => Promise<ProbeRunner> }[] = [
    { name: 'Boot', envVar: 'TABBY_BOOT_PROBE', load: () => import('./bootProbe').then(m => m.runBootProbe) },
    { name: 'Connections', envVar: 'TABBY_CONNECTIONS_PROBE', load: () => import('./connectionsProbe').then(m => m.runConnectionsProbe) },
    { name: 'Sidebar', envVar: 'TABBY_SIDEBAR_PROBE', load: () => import('./sidebarProbe').then(m => m.runSidebarProbe) },
    { name: 'Terminal', envVar: 'TABBY_TERMINAL_PROBE', load: () => import('./terminalProbe').then(m => m.runTerminalProbe) },
    { name: 'Perf', envVar: 'TABBY_PERF_PROBE', load: () => import('./perfProbe').then(m => m.runPerfProbe) },
    { name: 'Polish', envVar: 'TABBY_POLISH_PROBE', load: () => import('./polishProbe').then(m => m.runPolishProbe) },
    { name: 'ZMODEM', envVar: 'TABBY_ZMODEM_PROBE', load: () => import('./zmodemProbe').then(m => m.runZmodemProbe) },
]

export async function runProbes (injector: Injector): Promise<void> {
    const env = await readProbeEnv(injector.get(Backend))
    for (const probe of PROBES) {
        if (env[probe.envVar]) {
            probe.load().then(run => run(injector, env)).catch(error => {
                console.error(`${probe.name} probe failed:`, error)
            })
        }
    }
}
