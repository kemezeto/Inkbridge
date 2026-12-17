#!/usr/bin/env node
// DCO 1.1 check (docs/adr/0011-governance-and-engineering.md): every commit must contain a
// "Signed-off-by: Name <email>" trailer. Usage: node scripts/dco-check.mjs [<range>]
// With no range, checks HEAD when a commit exists.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SIGNOFF_RE = /^Signed-off-by:\s+.+\s+<[^<>\s]+@[^<>\s]+>\s*$/im

export function hasSignoff(message) {
  return SIGNOFF_RE.test(message)
}

function runCheck() {
  const rangeArg = process.argv[2]
  const git = (args) => execFileSync('git', args, { encoding: 'utf8' })

  let range = rangeArg
  if (!range) {
    try {
      git(['rev-parse', '--verify', '--quiet', 'HEAD'])
      range = 'HEAD'
    } catch {
      console.log('DCO check: no commits to check (repository has no HEAD yet).')
      return
    }
  }

  let raw
  try {
    raw = git(['log', '--format=format:%H%x1f%B%x1e', range])
  } catch (error) {
    console.error(`DCO check failed to read git range "${range}": ${error.message}`)
    process.exit(1)
  }

  const commits = raw
    .split('\x1e')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const sep = chunk.indexOf('\x1f')
      return {
        hash: chunk.slice(0, sep),
        message: chunk.slice(sep + 1),
      }
    })

  if (commits.length === 0) {
    console.log(`DCO check: no commits in range "${range}".`)
    return
  }

  const missing = commits.filter((c) => !hasSignoff(c.message))
  if (missing.length > 0) {
    console.error(
      `DCO check failed: ${missing.length} commit(s) missing a valid Signed-off-by trailer:`,
    )
    for (const c of missing) console.error(`  - ${c.hash.slice(0, 12)}`)
    console.error('Use `git commit -s` (or `git commit --amend -s`) to add the DCO sign-off.')
    process.exit(1)
  }
  console.log(`DCO check passed (${commits.length} commit(s) signed off).`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) runCheck()
