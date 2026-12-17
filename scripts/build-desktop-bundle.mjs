#!/usr/bin/env node
// Builds runtime resources embedded in the packaged Electron desktop app:
//   apps/desktop/build-resources/server/main.mjs      bundled Headless Host + workspace packages
//   apps/desktop/build-resources/server/node_modules/node-pty   native PTY runtime (unbundled)
//   apps/desktop/build-resources/testkit/acp-test-agent.mjs     bundled deterministic test agent
// Run after `pnpm build` (requires packages/apps dist outputs).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const resourcesDir = path.join(repoRoot, 'apps/desktop/build-resources')
const serverDistEntry = path.join(repoRoot, 'apps/server/dist/main.js')
const testAgentEntry = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')

for (const required of [serverDistEntry, testAgentEntry]) {
  if (!fs.existsSync(required)) {
    console.error(`Missing build output: ${required}. Run \`pnpm build\` first.`)
    process.exit(1)
  }
}

fs.rmSync(resourcesDir, { recursive: true, force: true })
fs.mkdirSync(path.join(resourcesDir, 'server'), { recursive: true })
fs.mkdirSync(path.join(resourcesDir, 'testkit'), { recursive: true })

await build({
  entryPoints: [serverDistEntry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outfile: path.join(resourcesDir, 'server/main.mjs'),
  external: ['node-pty'],
  banner: {
    js: "import { createRequire as __ibCreateRequire } from 'node:module'; const require = __ibCreateRequire(import.meta.url);",
  },

  sourcemap: false,
  legalComments: 'none',
  logLevel: 'warning',
})

await build({
  entryPoints: [testAgentEntry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outfile: path.join(resourcesDir, 'testkit/acp-test-agent.mjs'),
  banner: {
    js: "import { createRequire as __ibCreateRequire } from 'node:module'; const require = __ibCreateRequire(import.meta.url);",
  },
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'warning',
})

// Copy the native node-pty runtime for the current platform next to the server bundle so Node
// resolves the external `node-pty` import from resources/server/node_modules.
const requireFromWorkspace = createRequire(path.join(repoRoot, 'packages/workspace/package.json'))
const nodePtyEntry = fs.realpathSync(requireFromWorkspace.resolve('node-pty'))
const nodePtyRoot = path.resolve(path.dirname(nodePtyEntry), '..')
const nodePtyDest = path.join(resourcesDir, 'server/node_modules/node-pty')
fs.mkdirSync(path.dirname(nodePtyDest), { recursive: true })
const copyInto = (relative) => {
  const source = path.join(nodePtyRoot, relative)
  if (!fs.existsSync(source)) return
  const destination = path.join(nodePtyDest, relative)
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.cpSync(source, destination, { recursive: true, preserveTimestamps: true })
}
for (const entry of ['package.json', 'LICENSE', 'lib', 'build/Release', 'prebuilds']) {
  const source = path.join(nodePtyRoot, entry)
  if (entry === 'prebuilds') {
    const platformDir = `${process.platform}-${process.arch}`
    if (fs.existsSync(path.join(source, platformDir))) copyInto(`prebuilds/${platformDir}`)
  } else {
    copyInto(entry)
  }
}
for (const helper of [
  path.join(nodePtyDest, 'build/Release/spawn-helper'),
  path.join(nodePtyDest, `prebuilds/${process.platform}-${process.arch}/spawn-helper`),
]) {
  if (fs.existsSync(helper)) {
    try {
      fs.chmodSync(helper, fs.statSync(helper).mode | 0o111)
    } catch {
      // ignore chmod errors on platforms without executable bits
    }
  }
}

const serverStat = fs.statSync(path.join(resourcesDir, 'server/main.mjs'))
const agentStat = fs.statSync(path.join(resourcesDir, 'testkit/acp-test-agent.mjs'))
console.log(
  `Desktop runtime bundle ready: server/main.mjs ${(serverStat.size / 1024).toFixed(0)} KB, testkit/acp-test-agent.mjs ${(agentStat.size / 1024).toFixed(0)} KB, node-pty ${process.platform}-${process.arch}`,
)
