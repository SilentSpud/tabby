/** The config.yaml the demo starts from: profile groups, SSH hosts with forwards, Telnet, serial */
import * as yaml from 'js-yaml'
import type { DemoOS } from './hosts'

export function demoConfig (os: DemoOS): string {
    const serialPort = os === 'windows' ? 'COM3' : os === 'macos' ? '/dev/cu.usbserial-0001' : '/dev/ttyUSB0'
    const config = {
        version: 8,
        enableWelcomeTab: false,
        recoverTabs: true,
        // The sidebar's sessions, tunnels and transfers need the restored tabs connected
        recoverTabsConnect: true,
        appearance: {
            dock: 'off',
        },
        terminal: {
            showRecentProfiles: 3,
        },
        // Every optional block of the sidebar on, each with something to show
        sidebarPlus: {
            showRecentProfiles: true,
            showTags: true,
            pingIntervalSeconds: 5,
            favorites: ['ssh:demo-prod-web'],
            profileNotes: {
                'ssh:demo-prod-db': 'Replica lag alert fires above 30 s. Failover runbook: wiki/db-failover',
                'demo-staging': 'Rebuilt every Monday at 06:00 UTC',
            },
            profileTags: {
                'ssh:demo-prod-web': ['web', 'eu-west'],
                'ssh:demo-prod-db': ['db', 'eu-west'],
                'ssh:demo-bastion': ['jump'],
                'ssh:demo-pi': ['iot'],
            },
            snippetLibrary: [
                { id: 'demo-snippet-logs', name: 'Follow the app log', command: 'tail -f /var/log/{{service=app}}.log' },
                { id: 'demo-snippet-disk', name: 'Disk usage', command: 'df -h' },
                { id: 'demo-snippet-restart', name: 'Restart nginx', command: 'sudo systemctl restart nginx' },
            ],
            snippetAttachments: {
                'demo-production': ['demo-snippet-logs', 'demo-snippet-disk'],
                'ssh:demo-prod-web': ['demo-snippet-restart'],
                'demo-homelab': ['demo-snippet-disk'],
            },
            workspaces: [{
                id: 'demo-workspace-oncall',
                name: 'On call',
                icon: 'fas fa-bell',
                color: '#e5484d',
                // Something for the hidden items panel to list
                hiddenProfileIds: ['ssh:demo-down'],
                hiddenGroupIds: ['demo-homelab'],
                favorites: ['ssh:demo-prod-db'],
                favoriteGroups: [],
                groupOrder: {},
                profileOrder: {},
            }],
        },
        groups: [
            { id: 'demo-production', name: 'Production', icon: 'fas fa-server', color: '#e5484d' },
            { id: 'demo-staging', name: 'Staging', icon: 'fas fa-flask', color: '#f5a524' },
            { id: 'demo-homelab', name: 'Home lab', icon: 'fas fa-house', color: '#30a46c' },
            { id: 'demo-network', name: 'Network gear', icon: 'fas fa-network-wired', parentGroupId: 'demo-homelab' },
        ],
        profiles: [
            {
                id: 'ssh:demo-prod-web',
                type: 'ssh',
                name: 'prod-web-01',
                group: 'demo-production',
                icon: 'fas fa-globe',
                color: '#e5484d',
                options: {
                    host: 'prod-web-01.example.com',
                    user: 'deploy',
                    forwardedPorts: [
                        { type: 'Local', host: '127.0.0.1', port: 3000, targetAddress: 'localhost', targetPort: 3000, description: 'App server' },
                        { type: 'Local', host: '127.0.0.1', port: 9090, targetAddress: 'prometheus.internal', targetPort: 9090, description: 'Prometheus' },
                        { type: 'Remote', host: '127.0.0.1', port: 8022, targetAddress: '127.0.0.1', targetPort: 22, description: 'Reverse SSH for support' },
                        { type: 'Dynamic', host: '127.0.0.1', port: 1080, targetAddress: '', targetPort: 0, description: 'SOCKS proxy into the VPC' },
                    ],
                },
            },
            {
                id: 'ssh:demo-prod-db',
                type: 'ssh',
                name: 'prod-db-01',
                group: 'demo-production',
                icon: 'fas fa-database',
                options: {
                    host: 'prod-db-01.example.com',
                    user: 'postgres',
                    jumpHost: 'ssh:demo-bastion',
                    forwardedPorts: [
                        { type: 'Local', host: '127.0.0.1', port: 5432, targetAddress: 'localhost', targetPort: 5432, description: 'PostgreSQL' },
                    ],
                },
            },
            {
                id: 'ssh:demo-bastion',
                type: 'ssh',
                name: 'bastion',
                group: 'demo-production',
                icon: 'fas fa-shield-halved',
                options: { host: 'bastion.example.com', user: 'ops', agentForward: true },
            },
            {
                id: 'ssh:demo-staging',
                type: 'ssh',
                name: 'staging-app (password)',
                group: 'demo-staging',
                options: { host: 'staging.example.com', user: 'ubuntu', auth: 'password' },
            },
            {
                id: 'ssh:demo-down',
                type: 'ssh',
                name: 'legacy-ftp (offline)',
                group: 'demo-staging',
                options: { host: 'legacy-ftp.unreachable.example.com', user: 'admin' },
            },
            {
                id: 'ssh:demo-pi',
                type: 'ssh',
                name: 'raspberrypi',
                group: 'demo-homelab',
                icon: 'fab fa-raspberry-pi',
                color: '#c51a4a',
                options: { host: 'pi.home.lan', user: 'pi', x11: true },
            },
            {
                id: 'telnet:demo-switch',
                type: 'telnet',
                name: 'core-switch',
                group: 'demo-network',
                icon: 'fas fa-ethernet',
                options: { host: 'switch.home.lan', port: 23, inputMode: null },
            },
            {
                id: 'serial:demo-esp32',
                type: 'serial',
                name: 'greenhouse ESP32',
                group: 'demo-homelab',
                icon: 'fas fa-microchip',
                options: { port: serialPort, baudrate: 115200 },
            },
        ],
    }
    return yaml.dump(config)
}
