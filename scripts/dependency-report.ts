#!/usr/bin/env bun
// Dependency report for CI: every third-party package with its version and license, and the known
// vulnerabilities in them, as Markdown (for people and the job summary) and JSON (for tools).
//
//   bun scripts/dependency-report.ts --sbom sbom.spdx.json [--vulns grype.json]
//       [--cargo Cargo.toml ...] --out dir [--title name] [--summary]
//
// Rust packages and their licenses come from `cargo metadata` for each manifest (a Cargo.lock has no
// licenses); everything else comes from the SPDX SBOM. --vulns is Grype's JSON output for that SBOM.
// --summary also writes the overview to $GITHUB_STEP_SUMMARY.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
    options: {
        sbom: { type: 'string' },
        vulns: { type: 'string' },
        cargo: { type: 'string', multiple: true, default: [] },
        out: { type: 'string' },
        title: { type: 'string', default: 'Dependencies' },
        summary: { type: 'boolean', default: false },
    },
})
if (!args.sbom || !args.out) {
    console.error('usage: dependency-report.ts --sbom file --out dir [--vulns file] [--cargo manifest ...]')
    process.exit(2)
}

interface Package {
    ecosystem: string
    name: string
    version: string
    license: string
    source: string
    locations: string[]
}

interface Vulnerability {
    id: string
    severity: string
    ecosystem: string
    name: string
    version: string
    fixedIn: string
    description: string
    url: string
}

const SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Negligible', 'Unknown']
const key = (p: Package) => `${p.ecosystem}:${p.name}@${p.version}`
const packages = new Map<string, Omit<Package, 'locations'> & { locations: Set<string> }>()
const add = (p: Package) => {
    const old = packages.get(key(p))
    if (!old) {
        packages.set(key(p), { ...p, locations: new Set(p.locations) })
    } else {
        p.locations.forEach((l) => old.locations.add(l))
        if (!old.license && p.license) {old.license = p.license}
    }
}

// Rust: what each workspace resolves, minus its own crates
for (const manifest of args.cargo) {
    const meta = JSON.parse(
        execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifest], {
            encoding: 'utf8',
            maxBuffer: 256 << 20,
        }),
    )
    const members = new Set(meta.workspace_members)
    for (const p of meta.packages) {
        if (members.has(p.id) || !p.source) {continue}
        add({
            ecosystem: 'cargo',
            name: p.name,
            version: p.version,
            license: p.license ?? (p.license_file ? `see ${p.license_file}` : ''),
            source: p.source.startsWith('registry+') ? 'crates.io' : p.source.replace(/#.*/, ''),
            locations: [manifest.replace(/Cargo\.toml$/, 'Cargo.lock')],
        })
    }
}

// Everything else: the SBOM's packages, by their package URL
const sbom = JSON.parse(readFileSync(args.sbom, 'utf8'))
const spdxLicense = (v?: string) => (v && v !== 'NOASSERTION' && v !== 'NONE' ? v : '')
for (const p of sbom.packages ?? []) {
    const purl = (p.externalRefs ?? []).find((r) => r.referenceType === 'purl')?.referenceLocator
    if (!purl) {continue}
    const ecosystem = purl.slice(4, purl.indexOf('/'))
    // cargo metadata already gave these, with licenses
    if (ecosystem === 'cargo' && args.cargo.length) {continue}
    const location = /: (\/\S+)$/.exec(p.sourceInfo ?? '')?.[1]?.replace(/^\//, '') ?? ''
    // The project's own package.json files, and stubs like rxjs/operators that only redirect imports
    if (ecosystem === 'npm' && location.endsWith('package.json') && !location.includes('node_modules/')) {continue}
    if (!p.versionInfo || p.versionInfo === 'UNKNOWN') {continue}
    add({
        ecosystem,
        name: p.name,
        version: p.versionInfo ?? '',
        license: spdxLicense(p.licenseConcluded) || spdxLicense(p.licenseDeclared),
        source: purl.split('@')[0],
        locations: location ? [location] : [],
    })
}

const list = [...packages.values()]
    .map((p) => ({ ...p, locations: [...p.locations].sort() }))
    .sort((a, b) => a.ecosystem.localeCompare(b.ecosystem) || a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

// Vulnerabilities: Grype's matches, one row per advisory and package
const vulns: Vulnerability[] = []
if (args.vulns) {
    const grype = JSON.parse(readFileSync(args.vulns, 'utf8'))
    const seen = new Set<string>()
    for (const m of grype.matches ?? []) {
        const row: Vulnerability = {
            id: m.vulnerability.id,
            severity: m.vulnerability.severity ?? 'Unknown',
            ecosystem: m.artifact.type,
            name: m.artifact.name,
            version: m.artifact.version,
            fixedIn: (m.vulnerability.fix?.versions ?? []).join(', '),
            description: (m.vulnerability.description ?? m.relatedVulnerabilities?.[0]?.description ?? '').split('\n')[0],
            url: m.vulnerability.dataSource ?? '',
        }
        const k = `${row.id} ${row.name}@${row.version}`
        if (!seen.has(k)) {
            seen.add(k)
            vulns.push(row)
        }
    }
    const rank = (s: string) => (SEVERITIES.indexOf(s) + SEVERITIES.length + 1) % (SEVERITIES.length + 1)
    vulns.sort((a, b) => rank(a.severity) - rank(b.severity) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

// ---- Markdown

const cell = (s: string | number) => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const table = (head: string[], rows: (string | number)[][]) =>
    [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n')
const countBy = <T>(items: T[], f: (item: T) => string): [string, number][] => {
    const m = new Map<string, number>()
    for (const i of items) {m.set(f(i), (m.get(f(i)) ?? 0) + 1)}
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

const ecosystems = countBy(list, (p) => p.ecosystem)
const licenses = countBy(list, (p) => p.license || '(none found)')
const unlicensed = list.filter((p) => !p.license)
const bySeverity = countBy(vulns, (v) => v.severity)

const overview = [
    `## ${args.title}`,
    '',
    `${list.length} third-party packages${sbom.name ? ` in \`${sbom.name}\`` : ''}.`,
    '',
    table(['Ecosystem', 'Packages'], ecosystems),
    '',
    '### Vulnerabilities',
    '',
    args.vulns
        ? vulns.length
            ? `${vulns.length} known: ${bySeverity.map(([s, n]) => `${n} ${s.toLowerCase()}`).join(', ')}.\n\n` +
              table(
                  ['Severity', 'Advisory', 'Package', 'Version', 'Fixed in'],
                  vulns.map((v) => [v.severity, v.url ? `[${v.id}](${v.url})` : v.id, `${v.name} (${v.ecosystem})`, v.version, v.fixedIn || 'no fix yet']),
              )
            : 'None known.'
        : 'Not scanned.',
    '',
    '### Licenses',
    '',
    table(['License', 'Packages'], licenses),
    '',
].join('\n')

const full = [
    overview,
    '### Packages without a license',
    '',
    unlicensed.length
        ? table(['Package', 'Version', 'Ecosystem', 'Found in'], unlicensed.map((p) => [p.name, p.version, p.ecosystem, p.locations.join(', ')]))
        : 'None.',
    '',
    '### All packages',
    '',
    table(['Package', 'Version', 'Ecosystem', 'License', 'Source', 'Found in'], list.map((p) => [p.name, p.version, p.ecosystem, p.license, p.source, p.locations.join(', ')])),
    '',
].join('\n')

mkdirSync(args.out, { recursive: true })
writeFileSync(join(args.out, 'dependencies.md'), full)
writeFileSync(
    join(args.out, 'dependencies.json'),
    JSON.stringify({ name: sbom.name ?? null, created: sbom.creationInfo?.created ?? null, packages: list, vulnerabilities: vulns }, null, 2) + '\n',
)
if (args.summary && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, overview + '\nThe full list is in the dependency report artifact.\n')
}
console.log(`${list.length} packages, ${vulns.length} vulnerabilities → ${args.out}`)
