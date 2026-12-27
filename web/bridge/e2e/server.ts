// The real server for end-to-end runs: `crates/server/tests/e2e_serve.rs` on a fresh SQLite file with GitHub mocked,
// serving `public/`. Needs `bun run build` first for /bridge, and `bun run --cwd webapp build` for the pages and the
// Tabby app.
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Frame, Page } from 'playwright'

export const ROOT = resolve(import.meta.dir, '../..')
// What webapp/ wrote next to the app it built
export const VERSION: string = existsSync(join(ROOT, 'public/tabby-app/version.json'))
  ? JSON.parse(readFileSync(join(ROOT, 'public/tabby-app/version.json'), 'utf8')).version
  : ''
// Same value as ALICE_TOKEN in e2e_serve.rs
export const ALICE_TOKEN = 'e2e0'.repeat(32)

const slash = (p: string): string => p.replace(/\\/g, '/')

export interface Server { base: string, stop: () => void }

function env (dir: string, port: number, extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // Django form, as in .env; the server adds mode=rwc
    DATABASE_URL: `sqlite:///${slash(dir)}/tabby.db`,
    SECRET_KEY: 'e2e-not-secret',
    SOCIAL_AUTH_GITHUB_KEY: 'gh-client',
    SOCIAL_AUTH_GITHUB_SECRET: 'gh-secret',
    PORT: String(port),
    SITE_ROOT: join(ROOT, 'public'),
    RUST_LOG: process.env.RUST_LOG ?? 'warn',
    ...extra,
  }
}

export async function startServer (port = Number(process.env.E2E_PORT ?? 9876), extra: Record<string, string> = {}): Promise<Server> {
  if (!existsSync(join(ROOT, 'public/bridge'))) throw new Error('run `bun run build` first')
  if (!VERSION || !existsSync(join(ROOT, 'public/pages/page.js'))) throw new Error('run `bun run --cwd webapp build` first')
  const dir = mkdtempSync(join(tmpdir(), 'tabby-e2e-'))
  const vars = env(dir, port, extra)
  // Run the test binary itself: killing `cargo test` on Windows would leave it holding the port
  const build = spawnSync('cargo', ['test', '-q', '-p', 'tabby-server', '--test', 'e2e_serve', '--no-run', '--message-format=json'], { cwd: ROOT, env: vars, encoding: 'utf8', maxBuffer: 1 << 28 })
  const exe = build.stdout.split(/\r?\n/).map(l => { try { return JSON.parse(l) } catch { return null } })
    .find(m => m?.reason === 'compiler-artifact' && m.target?.name === 'e2e_serve')?.executable as string | undefined
  if (!exe) throw new Error(`building e2e_serve failed: ${build.stderr}`)
  const child: ChildProcess = spawn(exe, ['--ignored', '--nocapture', 'serve_for_playwright'], { cwd: join(ROOT, 'crates/server'), env: vars, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((ready, fail) => {
    let out = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      if (out.includes('e2e server listening')) ready()
    })
    child.on('exit', code => { fail(new Error(`e2e server exited with ${code}: ${out}`)) })
  })
  return { base: `http://127.0.0.1:${port}`, stop: () => { child.kill() } }
}

const begin = (url: URL): boolean => url.pathname.startsWith('/api/1/auth/social/login/')

// Signs in through the real login flow. The browser never reaches GitHub: the server's redirect to its authorize
// page is swapped for the callback with `persona` as the code (Playwright doesn't route a redirect's target).
export async function login (page: Page, base: string, persona: string): Promise<void> {
  await page.route(begin, async route => {
    // Hops on our own origin (the trailing-slash redirect) are followed here, since the browser's wouldn't be routed
    let res = await route.fetch({ maxRedirects: 0 })
    let to = new URL(res.headers().location ?? '', base)
    while (to.origin === base) {
      res = await route.fetch({ url: to.toString(), maxRedirects: 0 })
      to = new URL(res.headers().location ?? '', base)
    }
    const back = new URL(to.searchParams.get('redirect_uri') ?? '')
    back.searchParams.set('code', persona)
    back.searchParams.set('state', to.searchParams.get('state') ?? '')
    await route.fulfill({ response: res, headers: { ...res.headers(), location: back.toString() } })
  })
  await page.goto(`${base}/login`)
  await page.getByText('GitHub').click()
  await page.waitForURL(`${base}/`)
  await page.unroute(begin)
}

export async function terminal (page: Page): Promise<Frame> {
  await page.locator('iframe.main-frame:not([hidden])').waitFor({ timeout: 30_000 })
  for (let i = 0; i < 300; i++) {
    const frame = page.frames().find(f => f.url().includes('/terminal'))
    if (frame && await frame.evaluate(() => '__connector__' in window).catch(() => false)) return frame
    await page.waitForTimeout(100)
  }
  throw new Error('the terminal iframe never got its connector')
}

// As the terminal's Settings → Tabby Web does it: the page has no buttons of its own while a terminal is loaded
export async function openDialog (page: Page, action: 'configs' | 'settings'): Promise<void> {
  const frame = await terminal(page)
  await frame.evaluate(async a => { await (window as any).__connector__.runHostAction(a) }, action)
  await page.locator('dialog[open] .dlg-box').waitFor()
}
