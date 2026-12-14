/** The machines the demo pretends to reach: this computer, SSH servers, WSL */
import { VFS } from './vfs'

export type DemoOS = 'windows'|'macos'|'linux'

export interface Host {
    /** Short name, as in the prompt */
    hostname: string
    user: string
    uid: number
    home: string
    /** `/etc/os-release` PRETTY_NAME */
    pretty: string
    kernel: string
    arch: string
    ip: string
    fs: VFS
    /** Printed after login (SSH) */
    motd?: string
    /** Followed by `tail -f` and the like */
    logFile?: string
    /** Wants a password; any password is accepted */
    needsPassword?: boolean
    role: 'web'|'db'|'pi'|'bastion'|'generic'|'local'|'wsl'
}

const KiB = 1024
const MiB = 1024 * KiB
const GiB = 1024 * MiB

const day = 86400_000

function dateStamp (offsetDays: number): string {
    return new Date(Date.now() - offsetDays * day).toISOString().slice(0, 10)
}

const IPS = ['203.0.113.24', '198.51.100.7', '192.0.2.55', '203.0.113.181', '198.51.100.230', '192.0.2.14', '203.0.113.92']
const PATHS = ['/', '/api/v1/session', '/api/v1/profiles', '/assets/app.3f9c2e.js', '/assets/style.81ab0d.css', '/login', '/api/v1/sync', '/favicon.ico', '/api/v1/configs/42', '/healthz']
const AGENTS = ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36', 'Tabby/1.0.230 (Windows NT 10.0)', 'curl/8.11.1', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6)', 'kube-probe/1.31']

function pick<T> (list: T[]): T {
    return list[Math.floor(Math.random() * list.length)]
}

/** One line of a plausible nginx access log, stamped now */
export function accessLogLine (at = new Date()): string {
    const status = Math.random() < 0.9 ? 200 : pick([301, 304, 404, 499, 502])
    const method = Math.random() < 0.8 ? 'GET' : pick(['POST', 'PUT', 'DELETE'])
    const stamp = at.toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) ([\d:]+) GMT$/, '$1/$2/$3:$4 +0000')
    const bytes = Math.floor(Math.random() * 48000) + 120
    return `${pick(IPS)} - - [${stamp}] "${method} ${pick(PATHS)} HTTP/2.0" ${status} ${bytes} "-" "${pick(AGENTS)}"`
}

/** One line of a plausible syslog, stamped now */
export function syslogLine (hostname: string, at = new Date()): string {
    const stamp = at.toLocaleString('en-US', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(',', '')
    const messages = [
        'systemd[1]: Started session-412.scope - Session 412 of User deploy.',
        'sshd[18342]: Accepted publickey for deploy from 198.51.100.7 port 51874 ssh2: ED25519 SHA256:q2V9...',
        'CRON[19022]: (root) CMD (command -v debian-sa1 > /dev/null && debian-sa1 1 1)',
        'kernel: [UFW BLOCK] IN=eth0 OUT= SRC=192.0.2.200 DST=10.0.1.12 PROTO=TCP DPT=3389',
        'postgres[1022]: LOG:  checkpoint complete: wrote 1832 buffers (11.2%)',
        'systemd[1]: Starting apt-daily.service - Daily apt download activities...',
        'node[2211]: GET /api/v1/sync 200 12.418 ms - 482',
    ]
    return `${stamp} ${hostname} ${pick(messages)}`
}

const BASHRC = `# ~/.bashrc: executed by bash(1) for non-login shells.
case $- in
    *i*) ;;
      *) return;;
esac
HISTCONTROL=ignoreboth
HISTSIZE=1000
shopt -s checkwinsize
alias ll='ls -alF'
alias la='ls -A'
export EDITOR=vim
`

const NGINX_SITE = `server {
    listen 443 ssl http2;
    server_name app.example.com;
    root /var/www/app/current/public;

    ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;

    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
`

const DEPLOY_SH = `#!/usr/bin/env bash
set -euo pipefail
RELEASE=$(date +%Y%m%d%H%M%S)
git -C /var/www/app/repo fetch --depth 1 origin main
git -C /var/www/app/repo worktree add /var/www/app/releases/$RELEASE origin/main
(cd /var/www/app/releases/$RELEASE && npm ci --omit=dev && npm run build)
ln -sfn /var/www/app/releases/$RELEASE /var/www/app/current
sudo systemctl reload app nginx
echo "Deployed $RELEASE"
`

const README = `# Tabby

A terminal, SSH, Telnet and serial client.

This file lives in the demo's in-memory filesystem. Changes you make here
disappear when the page reloads.
`

const NOTES = `# Notes

- Rotate the staging TLS certificate before the 20th
- prod-db-01: vacuum analyze after the migration
- Ask about the bastion's new port knock config
`

function linuxBase (fs: VFS, host: { hostname: string, pretty: string, user: string, home: string }): void {
    const root = { user: 'root', uid: 0 }
    fs.file('/etc/hostname', `${host.hostname}\n`, 0o644, root)
    fs.file('/etc/os-release', `PRETTY_NAME="${host.pretty}"\nNAME="${host.pretty.split(' ')[0]}"\nID=${host.pretty.split(' ')[0].toLowerCase()}\n`, 0o644, root)
    fs.file('/etc/hosts', `127.0.0.1 localhost\n127.0.1.1 ${host.hostname}\n10.0.1.12 prod-web-01\n10.0.1.20 prod-db-01\n`, 0o644, root)
    fs.file('/etc/ssh/sshd_config', 'Port 22\nPermitRootLogin no\nPasswordAuthentication no\nX11Forwarding yes\n', 0o644, root)
    fs.mkdir('/tmp', true, root)
    fs.get('/tmp').mode = 0o1777
    fs.mkdir('/usr/bin', true, root)
    fs.mkdir('/usr/local/bin', true, root)
    fs.mkdir('/opt', true, root)
    fs.mkdir('/root', true, root)
    fs.get('/root').mode = 0o700
    fs.mkdir('/var/log', true, root)
    fs.file('/var/log/syslog', Array.from({ length: 40 }, (_, i) => syslogLine(host.hostname, new Date(Date.now() - (40 - i) * 37_000))).join('\n') + '\n', 0o640, root)
    fs.file('/var/log/auth.log', { size: 182 * KiB }, 0o640, root)
    fs.file('/var/log/kern.log', { size: 96 * KiB }, 0o640, root)
    for (const name of ['bash', 'ls', 'cat', 'grep', 'ssh', 'tar', 'gzip', 'curl', 'python3', 'vim', 'top', 'htop', 'git', 'sudo']) {
        fs.file(`/usr/bin/${name}`, { size: 40 * KiB + name.length * 9137 }, 0o755, root)
    }
    fs.mkdir(host.home, true)
    fs.file(`${host.home}/.bashrc`, BASHRC)
    fs.file(`${host.home}/.profile`, '# ~/.profile\n[ -f ~/.bashrc ] && . ~/.bashrc\n')
    fs.file(`${host.home}/.bash_history`, 'sudo systemctl status nginx\ntail -f /var/log/nginx/access.log\ndf -h\nhtop\n', 0o600)
    fs.file(`${host.home}/.ssh/authorized_keys`, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoDemoDemoDemoDemoDemoDemoDemoDemoDemo demo@workstation\n', 0o600)
    fs.get(`${host.home}/.ssh`).mode = 0o700
}

function webServer (fs: VFS, home: string): void {
    const root = { user: 'root', uid: 0 }
    const www = { user: 'www-data', uid: 33 }
    fs.file('/etc/nginx/nginx.conf', 'user www-data;\nworker_processes auto;\nevents { worker_connections 1024; }\nhttp { include /etc/nginx/sites-enabled/*; }\n', 0o644, root)
    fs.file('/etc/nginx/sites-available/app.conf', NGINX_SITE, 0o644, root)
    fs.mkdir('/etc/nginx/sites-enabled', true, root)
    fs.symlink('/etc/nginx/sites-available/app.conf', '/etc/nginx/sites-enabled/app.conf')
    fs.file('/var/log/nginx/access.log', Array.from({ length: 60 }, (_, i) => accessLogLine(new Date(Date.now() - (60 - i) * 4000))).join('\n') + '\n', 0o640, www)
    fs.file('/var/log/nginx/access.log.1', { size: 23 * MiB }, 0o640, www)
    fs.file('/var/log/nginx/error.log', '2026/12/13 08:14:02 [warn] 1022#1022: *8812 an upstream response is buffered to a temporary file\n', 0o640, www)
    const releases = [3, 2, 1].map(d => dateStamp(d).replace(/-/g, '') + '1200')
    for (const release of releases) {
        const base = `/var/www/app/releases/${release}`
        fs.file(`${base}/package.json`, `{\n  "name": "app",\n  "version": "4.${releases.indexOf(release) + 10}.0",\n  "private": true\n}\n`, 0o644, www)
        fs.file(`${base}/public/index.html`, '<!doctype html>\n<html><head><title>App</title></head><body><div id="root"></div></body></html>\n', 0o644, www)
        fs.file(`${base}/public/assets/app.3f9c2e.js`, { size: 1.4 * MiB }, 0o644, www)
        fs.file(`${base}/public/assets/style.81ab0d.css`, { size: 212 * KiB }, 0o644, www)
        fs.file(`${base}/public/assets/logo.svg`, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"/></svg>\n', 0o644, www)
        fs.file(`${base}/server/index.js`, { size: 84 * KiB }, 0o644, www)
        fs.file(`${base}/.env`, 'NODE_ENV=production\nPORT=3000\nDATABASE_URL=postgres://app@prod-db-01/app\n', 0o600, www)
    }
    fs.symlink(`/var/www/app/releases/${releases[releases.length - 1]}`, '/var/www/app/current')
    fs.mkdir('/var/www/app/uploads/2026/12', true, www)
    for (let i = 1; i <= 14; i++) {
        fs.file(`/var/www/app/uploads/2026/12/IMG_${4100 + i}.jpg`, { size: Math.round((1.2 + (i * 0.37) % 3) * MiB) }, 0o644, www)
    }
    fs.file(`${home}/deploy.sh`, DEPLOY_SH, 0o755)
    fs.file(`${home}/maintenance.md`, '# Maintenance window\n\nSaturdays 02:00-04:00 UTC. Announce in #ops 24h before.\n')
    fs.file('/srv/backups/db-' + dateStamp(1) + '.sql.gz', { size: 1.84 * GiB }, 0o640)
    fs.file('/srv/backups/db-' + dateStamp(2) + '.sql.gz', { size: 1.81 * GiB }, 0o640)
    fs.file('/srv/backups/db-' + dateStamp(3) + '.sql.gz', { size: 1.79 * GiB }, 0o640)
    fs.file('/srv/backups/uploads-' + dateStamp(7) + '.tar.zst', { size: 6.3 * GiB }, 0o640)
}

function dbServer (fs: VFS, home: string): void {
    const pg = { user: 'postgres', uid: 113 }
    fs.file('/etc/postgresql/16/main/postgresql.conf', "listen_addresses = 'localhost,10.0.1.20'\nmax_connections = 200\nshared_buffers = 4GB\nwork_mem = 32MB\n", 0o644, pg)
    fs.file('/etc/postgresql/16/main/pg_hba.conf', 'local all postgres peer\nhost app app 10.0.1.0/24 scram-sha-256\n', 0o640, pg)
    fs.mkdir('/var/lib/postgresql/16/main/base', true, pg)
    for (let i = 0; i < 6; i++) {
        fs.file(`/var/lib/postgresql/16/main/base/${16384 + i}/${1259 + i * 7}`, { size: (40 + i * 113) * MiB }, 0o600, pg)
    }
    fs.file('/var/log/postgresql/postgresql-16-main.log', '2026-12-13 07:00:01 UTC [1022] LOG:  checkpoint starting: time\n2026-12-13 07:02:15 UTC [1022] LOG:  checkpoint complete\n', 0o640, pg)
    fs.file(`${home}/queries/slow-report.sql`, 'SELECT query, calls, mean_exec_time\nFROM pg_stat_statements\nORDER BY mean_exec_time DESC\nLIMIT 20;\n')
    fs.file(`${home}/queries/vacuum.sql`, 'VACUUM (VERBOSE, ANALYZE) public.events;\n')
}

function piServer (fs: VFS, home: string): void {
    fs.file(`${home}/homeassistant/configuration.yaml`, 'homeassistant:\n  name: Home\n  unit_system: metric\nhttp:\n  server_port: 8123\nsensor:\n  - platform: systemmonitor\n', 0o644)
    fs.file(`${home}/homeassistant/automations.yaml`, '- alias: Lights at sunset\n  trigger:\n    platform: sun\n    event: sunset\n', 0o644)
    fs.file(`${home}/scripts/backup.sh`, '#!/bin/sh\nrsync -a ~/homeassistant nas.home.lan:/volume1/backups/pi/\n', 0o755)
    fs.file(`${home}/timelapse/frames.tar`, { size: 742 * MiB })
    for (let i = 0; i < 8; i++) {
        fs.file(`${home}/timelapse/frame_${String(i).padStart(4, '0')}.jpg`, { size: Math.round(2.1 * MiB + i * 9000) })
    }
}

const PRETTY: Record<Host['role'], string> = {
    web: 'Ubuntu 24.04.1 LTS',
    db: 'Debian GNU/Linux 12 (bookworm)',
    pi: 'Raspbian GNU/Linux 12 (bookworm)',
    bastion: 'Alpine Linux v3.21',
    generic: 'Ubuntu 22.04.5 LTS',
    local: '',
    wsl: 'Ubuntu 24.04.1 LTS',
}

const MOTD: Partial<Record<Host['role'], (h: Host) => string>> = {
    web: h => `Welcome to ${h.pretty} (GNU/Linux ${h.kernel} ${h.arch})

 * Documentation:  https://help.ubuntu.com
 * Management:     https://landscape.canonical.com

  System information as of ${new Date().toUTCString()}

  System load:  0.42               Processes:             213
  Usage of /:   61.3% of 78.11GB   Users logged in:       1
  Memory usage: 47%                IPv4 address for eth0: ${h.ip}
  Swap usage:   0%

3 updates can be applied immediately.
To see these additional updates run: apt list --upgradable

Last login: ${new Date(Date.now() - 3 * 3600_000).toUTCString()} from 198.51.100.7
`,
    db: h => `Linux ${h.hostname} ${h.kernel} #1 SMP PREEMPT_DYNAMIC Debian ${h.kernel}-1 (2026-11-02) ${h.arch}

The programs included with the Debian GNU/Linux system are free software.
Last login: ${new Date(Date.now() - 26 * 3600_000).toUTCString()} from 10.0.1.12
`,
    pi: h => `Linux ${h.hostname} ${h.kernel} #1 SMP PREEMPT Raspberry Pi 5 ${h.arch}

Wi-Fi is currently blocked by rfkill.
Last login: ${new Date(Date.now() - 50 * 3600_000).toUTCString()} from 192.168.1.20
`,
    bastion: h => `Welcome to Alpine!

 * Authorized access only. Activity on ${h.hostname} is logged.
`,
}

function serverHost (role: Host['role'], hostname: string, user: string, ip: string, extra: Partial<Host> = {}): Host {
    const home = user === 'root' ? '/root' : `/home/${user}`
    const fs = new VFS('posix', { user, uid: 1000 })
    const pretty = PRETTY[role]
    linuxBase(fs, { hostname, pretty, user, home })
    if (role === 'web') {
        webServer(fs, home)
    } else if (role === 'db') {
        dbServer(fs, home)
    } else if (role === 'pi') {
        piServer(fs, home)
    }
    const host: Host = {
        hostname,
        user,
        uid: 1000,
        home,
        pretty,
        kernel: role === 'pi' ? '6.6.51+rpt-rpi-2712' : role === 'db' ? '6.1.0-28-amd64' : '6.8.0-49-generic',
        arch: role === 'pi' ? 'aarch64' : 'x86_64',
        ip,
        fs,
        role,
        logFile: role === 'web' ? '/var/log/nginx/access.log' : '/var/log/syslog',
        ...extra,
    }
    host.motd = MOTD[role]?.(host)
    return host
}

const remoteHosts = new Map<string, Host>()

/** The fake server behind `address` (`host` or `host:port`), made on first use */
export function remoteHost (address: string, user?: string): Host {
    const name = address.replace(/^\[|\]?(:\d+)?$/g, '').toLowerCase()
    const key = `${user ?? ''}@${name}`
    let host = remoteHosts.get(key)
    if (host) {
        return host
    }
    const short = name.split('.')[0] || 'server'
    if (name.includes('web')) {
        host = serverHost('web', short, user ?? 'deploy', '10.0.1.12')
    } else if (name.includes('db')) {
        host = serverHost('db', short, user ?? 'postgres', '10.0.1.20')
    } else if (name.includes('pi') || name.endsWith('.lan')) {
        host = serverHost('pi', short, user ?? 'pi', '192.168.1.41')
    } else if (name.includes('bastion') || name.includes('jump')) {
        host = serverHost('bastion', short, user ?? 'ops', '198.51.100.2')
    } else {
        host = serverHost('generic', short, user ?? 'ubuntu', '10.0.2.' + (10 + remoteHosts.size), {
            needsPassword: name.includes('staging'),
        })
    }
    remoteHosts.set(key, host)
    return host
}

export function localHost (os: DemoOS): Host {
    const user = 'demo'
    if (os === 'windows') {
        const fs = new VFS('win32', { user, uid: 1000 })
        const home = 'C:\\Users\\demo'
        localTree(fs, home, os)
        fs.mkdir('C:\\Windows\\System32', true, { user: 'SYSTEM', uid: 0 })
        fs.mkdir('C:\\Program Files\\Tabby', true, { user: 'SYSTEM', uid: 0 })
        fs.file('C:\\Program Files\\Tabby\\tabby.exe', { size: 18.4 * MiB }, 0o755, { user: 'SYSTEM', uid: 0 })
        return { hostname: 'DESKTOP-DEMO', user, uid: 1000, home, pretty: 'Windows 11 Pro', kernel: '10.0.26200', arch: 'x86_64', ip: '192.168.1.20', fs, role: 'local' }
    }
    const fs = new VFS('posix', { user, uid: 1000 })
    const home = os === 'macos' ? '/Users/demo' : '/home/demo'
    if (os === 'linux') {
        linuxBase(fs, { hostname: 'workstation', pretty: 'Fedora Linux 41 (Workstation Edition)', user, home })
    }
    localTree(fs, home, os)
    return {
        hostname: os === 'macos' ? 'Demos-MacBook-Pro' : 'workstation',
        user,
        uid: 1000,
        home,
        pretty: os === 'macos' ? 'macOS 15.2' : 'Fedora Linux 41 (Workstation Edition)',
        kernel: os === 'macos' ? '24.2.0' : '6.12.4-200.fc41.x86_64',
        arch: os === 'macos' ? 'arm64' : 'x86_64',
        ip: '192.168.1.20',
        fs,
        role: 'local',
        logFile: os === 'linux' ? '/var/log/syslog' : undefined,
    }
}

const SSH_CONFIG = `Host bastion
    HostName bastion.example.com
    User ops
    IdentityFile ~/.ssh/id_ed25519

Host nas
    HostName nas.home.lan
    User admin
    Port 2222

Host build-*
    User ci
    ProxyJump bastion
`

function localTree (fs: VFS, home: string, os: DemoOS): void {
    const p = (path: string) => fs.join(home, path)
    fs.mkdir(home, true)
    fs.file(p('Documents/notes.md'), NOTES)
    fs.file(p('Documents/quarterly-report.pdf'), { size: 2.4 * MiB })
    fs.file(p('Documents/network-diagram.drawio'), { size: 184 * KiB })
    fs.file(p('Downloads/ubuntu-24.04.1-live-server-amd64.iso'), { size: 2.6 * GiB })
    fs.file(p(os === 'windows' ? 'Downloads/tabby-1.0.230-setup-x64.exe' : os === 'macos' ? 'Downloads/tabby-1.0.230-macos-arm64.dmg' : 'Downloads/tabby-1.0.230-linux-x64.AppImage'), { size: 96 * MiB })
    fs.file(p('Downloads/site-assets.zip'), { size: 312 * MiB })
    fs.file(p('Pictures/screenshot-2026-12-12.png'), { size: 1.1 * MiB })
    fs.file(p('Projects/tabby/README.md'), README)
    fs.file(p('Projects/tabby/package.json'), '{\n  "name": "tabby-monorepo",\n  "private": true\n}\n')
    fs.file(p('Projects/tabby/.git/HEAD'), 'ref: refs/heads/main\n')
    fs.file(p('Projects/tabby/src/main.ts'), "console.log('hello from the demo')\n")
    fs.file(p('Projects/homelab/docker-compose.yml'), 'services:\n  grafana:\n    image: grafana/grafana:11.4.0\n    ports: ["3000:3000"]\n  prometheus:\n    image: prom/prometheus:v3.0.1\n')
    fs.file(p('Projects/homelab/.git/HEAD'), 'ref: refs/heads/main\n')
    fs.file(p('.ssh/config'), SSH_CONFIG, 0o600)
    fs.file(p('.ssh/id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----\n(demo key, not a real one)\n-----END OPENSSH PRIVATE KEY-----\n', 0o600)
    fs.file(p('.ssh/id_ed25519.pub'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoDemoDemoDemoDemoDemoDemoDemoDemoDemo demo@workstation\n')
    fs.file(p('.ssh/known_hosts'), 'prod-web-01.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKnownKnownKnownKnownKnownKnownKnownKnown\n')
    fs.mkdir(os === 'windows' ? 'C:\\Users\\demo\\AppData\\Local\\Temp' : '/tmp', true)
}

/** WSL's view: a Linux box with the Windows drive under /mnt/c */
export function wslHost (): Host {
    const host = serverHost('wsl', 'DESKTOP-DEMO', 'demo', '172.24.80.2')
    host.fs.file('/home/demo/projects/dotfiles/.zshrc', 'export ZSH="$HOME/.oh-my-zsh"\nplugins=(git docker kubectl)\n')
    host.fs.mkdir('/mnt/c/Users/demo', true)
    return host
}

export function formatSize (bytes: number): string {
    const units = ['B', 'K', 'M', 'G', 'T']
    let value = bytes
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit++
    }
    return unit ? `${value < 10 ? value.toFixed(1) : Math.round(value)}${units[unit]}` : `${bytes}`
}
