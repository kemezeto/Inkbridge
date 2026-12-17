#!/usr/bin/env node
// Repository postinstall: ensure node-pty's macOS prebuilt spawn-helper is executable.
// Some package managers/store extractions lose the executable bit on prebuilt helpers,
// which makes node-pty fail with "posix_spawnp failed" on macOS.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function chmodExecutable(filePath) {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return
    const mode = stat.mode | 0o111
    fs.chmodSync(filePath, mode)
  } catch {
    // ignore missing/unsupported paths (e.g. Windows)
  }
}

function fixNodePtyPrebuilds(packageDir) {
  const prebuilds = path.join(packageDir, 'prebuilds')
  if (!fs.existsSync(prebuilds)) return
  for (const platformDir of fs.readdirSync(prebuilds)) {
    const helper = path.join(prebuilds, platformDir, 'spawn-helper')
    if (fs.existsSync(helper)) chmodExecutable(helper)
  }
}

const pnpmDir = path.join(root, 'node_modules', '.pnpm')
if (fs.existsSync(pnpmDir)) {
  for (const entry of fs.readdirSync(pnpmDir)) {
    if (!entry.startsWith('node-pty@')) continue
    fixNodePtyPrebuilds(path.join(pnpmDir, entry, 'node_modules', 'node-pty'))
  }
}
fixNodePtyPrebuilds(path.join(root, 'node_modules', 'node-pty'))
