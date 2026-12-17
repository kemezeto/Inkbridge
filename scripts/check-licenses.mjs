#!/usr/bin/env node
// Scans installed third-party packages (pnpm .pnpm store) for license expressions compatible
// with the AGPL-3.0 allowlist in docs/adr/0011-governance-and-engineering.md.
// Anything outside the allowlist must be reviewed manually before adding to the allowlist.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const ALLOWED = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  // Approved in M1 Inc 0 (dev-only transitive deps; see docs/m1-notes/inc0-report.md):
  // BlueOak-1.0.0 (graceful-fs via electron tooling), CC-BY-4.0 (caniuse-lite data via browserslist).
  'BlueOak-1.0.0',
  'CC-BY-4.0',
  // Approved in M1 Inc 7 (dev-only packaging tooling via electron-builder; not shipped):
  // Python-2.0 (argparse), WTFPL (sanitize-filename, truncate-utf8-bytes, utf8-byte-length).
  'Python-2.0',
  'WTFPL',
])

function normalizeLicense(pkg) {
  if (typeof pkg.license === 'string') return pkg.license
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type
  if (Array.isArray(pkg.licenses)) {
    return pkg.licenses
      .map((l) => l?.type)
      .filter(Boolean)
      .join(' OR ')
  }
  return null
}

function isAllowed(expression) {
  if (!expression) return false
  const tokens = expression.replace(/[()]/g, ' ').split(/\s+/).filter(Boolean)
  let expectException = false
  for (const token of tokens) {
    if (token === 'OR' || token === 'AND') continue
    if (token === 'WITH') {
      expectException = true
      continue
    }
    if (expectException) {
      // SPDX license exception (e.g. "WITH LLVM-exception") does not change base license compatibility.
      expectException = false
      continue
    }
    if (!ALLOWED.has(token)) return false
  }
  return true
}

function collectFromNodeModules(nmDir, out) {
  if (!fs.existsSync(nmDir)) return
  for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    if (entry.name === '.bin' || entry.name === '.pnpm') continue
    if (entry.name.startsWith('@')) {
      const scopeDir = path.join(nmDir, entry.name)
      let scoped = []
      try {
        scoped = fs.readdirSync(scopeDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const sub of scoped) {
        const pkgJson = path.join(scopeDir, sub.name, 'package.json')
        if (fs.existsSync(pkgJson)) out.push(pkgJson)
      }
    } else {
      const pkgJson = path.join(nmDir, entry.name, 'package.json')
      if (fs.existsSync(pkgJson)) out.push(pkgJson)
    }
  }
}

const packageJsonFiles = []
const pnpmStore = path.join(root, 'node_modules', '.pnpm')
if (fs.existsSync(pnpmStore)) {
  for (const entry of fs.readdirSync(pnpmStore, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    collectFromNodeModules(path.join(pnpmStore, entry.name, 'node_modules'), packageJsonFiles)
  }
} else {
  collectFromNodeModules(path.join(root, 'node_modules'), packageJsonFiles)
}

const seen = new Map()
const violations = []
let skipped = 0

for (const file of packageJsonFiles) {
  let pkg
  try {
    pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    continue
  }
  if (!pkg.name || !pkg.version) continue
  const key = `${pkg.name}@${pkg.version}`
  if (seen.has(key)) continue
  const license = normalizeLicense(pkg)
  seen.set(key, license)
  // Workspace links are not inside .pnpm normally; skip private local packages without license.
  if (!license) {
    if (pkg.private === true) {
      skipped++
      continue
    }
    violations.push({ key, license: '(none)', file })
    continue
  }
  if (!isAllowed(license)) violations.push({ key, license, file })
}

if (violations.length > 0) {
  console.error(`License check failed: ${violations.length} package(s) outside the allowlist:`)
  for (const v of violations) console.error(`  - ${v.key}: ${v.license}`)
  console.error('Review with docs/adr/0011-governance-and-engineering.md before allowing.')
  process.exit(1)
}
console.log(
  `License check passed (${seen.size} third-party packages, allowlist: ${[...ALLOWED].join(', ')}).`,
)
if (skipped > 0) console.log(`  (${skipped} private package(s) without license field skipped)`)
