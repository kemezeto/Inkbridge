#!/usr/bin/env node
import fs from 'node:fs'
// Enforces the workspace package dependency direction defined in docs/adr/0006-repository-structure.md.
// Exit code 0 = no violations, 1 = violations found.
import { builtinModules } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Allowed internal dependencies per workspace package (ADR-0006, M1 layout). */
const ALLOWED_INTERNAL_DEPS = {
  '@inkbridge/protocol': [],
  '@inkbridge/core': ['@inkbridge/protocol'],
  '@inkbridge/storage': ['@inkbridge/protocol', '@inkbridge/core'],
  '@inkbridge/agent-runtime': ['@inkbridge/protocol', '@inkbridge/core'],
  '@inkbridge/workspace': ['@inkbridge/protocol', '@inkbridge/core'],
  '@inkbridge/access': ['@inkbridge/protocol', '@inkbridge/core'],
  '@inkbridge/client-sdk': ['@inkbridge/protocol'],
  '@inkbridge/ui': ['@inkbridge/protocol', '@inkbridge/client-sdk'],
  '@inkbridge/adapter-acp': ['@inkbridge/protocol', '@inkbridge/core', '@inkbridge/agent-runtime'],
  '@inkbridge/testkit': ['@inkbridge/protocol', '@inkbridge/core'],
  '@inkbridge/server': [
    '@inkbridge/protocol',
    '@inkbridge/core',
    '@inkbridge/storage',
    '@inkbridge/agent-runtime',
    '@inkbridge/workspace',
    '@inkbridge/access',
    '@inkbridge/adapter-acp',
  ],
  '@inkbridge/desktop': ['@inkbridge/protocol', '@inkbridge/client-sdk', '@inkbridge/ui'],
  '@inkbridge/web': ['@inkbridge/protocol', '@inkbridge/client-sdk', '@inkbridge/ui'],
}

/** Packages that must stay portable: no Node.js builtins. */
const NO_NODE_BUILTINS = new Set([
  '@inkbridge/protocol',
  '@inkbridge/client-sdk',
  '@inkbridge/ui',
  '@inkbridge/web',
])

const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])

function isBuiltin(specifier) {
  if (specifier.startsWith('node:')) return true
  const base = specifier.split('/')[0]
  return nodeBuiltins.has(specifier) || nodeBuiltins.has(base)
}

function findPackages() {
  const dirs = []
  for (const pattern of ['apps', 'packages', 'packages/adapters']) {
    const base = path.join(root, pattern)
    if (!fs.existsSync(base)) continue
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (pattern === 'packages' && entry.name === 'adapters') continue
      const dir = path.join(base, entry.name)
      if (fs.existsSync(path.join(dir, 'package.json'))) dirs.push(dir)
    }
  }
  return dirs
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function walkSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkSourceFiles(full, out)
    else if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name)) out.push(full)
  }
  return out
}

function extractSpecifiers(source) {
  const results = []
  const patterns = [
    /\b(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const re of patterns) {
    for (const match of source.matchAll(re)) {
      const specifier = match[1]
      const index = match.index ?? 0
      const line = source.slice(0, index).split('\n').length
      results.push({ specifier, line })
    }
  }
  return results
}

const packages = findPackages()
const knownNames = new Set()
const packageExports = new Map()
for (const dir of packages) {
  const pkg = readJson(path.join(dir, 'package.json'))
  knownNames.add(pkg.name)
  packageExports.set(pkg.name, new Set(Object.keys(pkg.exports ?? {})))
}

const violations = []
let filesScanned = 0

for (const dir of packages) {
  const pkg = readJson(path.join(dir, 'package.json'))
  const name = pkg.name
  const allowed = ALLOWED_INTERNAL_DEPS[name]
  if (!allowed) {
    violations.push({
      file: path.relative(root, path.join(dir, 'package.json')),
      message: `package "${name}" is not listed in ALLOWED_INTERNAL_DEPS (update scripts/check-boundaries.mjs deliberately with an ADR reference)`,
    })
    continue
  }

  // 1) declared internal dependencies must follow the allowed graph
  const declared = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
  }
  for (const dep of Object.keys(declared)) {
    if (!dep.startsWith('@inkbridge/')) continue
    if (!knownNames.has(dep)) {
      violations.push({
        file: path.relative(root, path.join(dir, 'package.json')),
        message: `declares unknown workspace package "${dep}"`,
      })
    } else if (dep !== name && !allowed.includes(dep)) {
      violations.push({
        file: path.relative(root, path.join(dir, 'package.json')),
        message: `package "${name}" must not depend on "${dep}" (allowed: ${allowed.join(', ') || 'none'})`,
      })
    }
  }

  // 2) source imports must follow the allowed graph and builtin restrictions
  for (const file of walkSourceFiles(path.join(dir, 'src'))) {
    filesScanned++
    const source = fs.readFileSync(file, 'utf8')
    const rel = path.relative(root, file)
    for (const { specifier, line } of extractSpecifiers(source)) {
      const where = `${rel}:${line}`
      if (specifier.startsWith('@inkbridge/')) {
        const target = [...knownNames].filter(
          (n) => specifier === n || specifier.startsWith(`${n}/`),
        )
        const exact = [...knownNames].find((n) => specifier === n)
        if (!exact) {
          // Allow explicitly exported subpaths (e.g. "./tokens.css" in package.json#exports).
          const subpathOwner = [...knownNames]
            .filter((n) => specifier.startsWith(`${n}/`))
            .sort((a, b) => b.length - a.length)[0]
          if (subpathOwner) {
            const subpath = `./${specifier.slice(subpathOwner.length + 1)}`
            if (packageExports.get(subpathOwner)?.has(subpath)) {
              if (subpathOwner !== name && !allowed.includes(subpathOwner)) {
                violations.push({
                  where,
                  message: `package "${name}" must not import "${subpathOwner}" (allowed: ${allowed.join(', ') || 'none'})`,
                })
              }
              continue
            }
            violations.push({
              where,
              message: `deep import "${specifier}" is forbidden; "${subpath}" is not an exported subpath of "${subpathOwner}"`,
            })
            continue
          }
          if (target.length > 0) {
            violations.push({
              where,
              message: `deep import "${specifier}" is forbidden; import the package public entry "${target[0]}"`,
            })
          } else {
            violations.push({ where, message: `unknown workspace package import "${specifier}"` })
          }
          continue
        }
        if (exact !== name && !allowed.includes(exact)) {
          violations.push({
            where,
            message: `package "${name}" must not import "${exact}" (allowed: ${allowed.join(', ') || 'none'})`,
          })
        }
        continue
      }
      if (isBuiltin(specifier) && NO_NODE_BUILTINS.has(name)) {
        violations.push({
          where,
          message: `package "${name}" must stay portable and must not import Node builtin "${specifier}"`,
        })
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`Boundary check failed with ${violations.length} violation(s):`)
  for (const v of violations) console.error(`  - ${v.where ?? v.file}: ${v.message}`)
  process.exit(1)
}
console.log(
  `Boundary check passed (${packages.length} workspace packages, ${filesScanned} source files scanned).`,
)
