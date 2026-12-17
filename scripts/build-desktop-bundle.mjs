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
fs.writeFileSync(
  path.join(resourcesDir, 'server/package.json'),
  JSON.stringify(
    {
      name: 'inkbridge-runtime',
      private: true,
      version: '0.0.0',
      dependencies: { 'node-pty': '1.1.0' },
    },
    null,
    2,
  ),
)

await build({
  entryPoints: [serverDistEntry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outfile: path.join(resourcesDir, 'server/main.mjs'),
  banner: {
    js: "import { createRequire as __ibCreateRequire } from 'node:module'; import { fileURLToPath as __ibFileURLToPath } from 'node:url'; import { dirname as __ibDirname } from 'node:path'; const require = __ibCreateRequire(import.meta.url); const __filename = __ibFileURLToPath(import.meta.url); const __dirname = __ibDirname(__filename);",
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
    js: "import { createRequire as __ibCreateRequire } from 'node:module'; import { fileURLToPath as __ibFileURLToPath } from 'node:url'; import { dirname as __ibDirname } from 'node:path'; const require = __ibCreateRequire(import.meta.url); const __filename = __ibFileURLToPath(import.meta.url); const __dirname = __ibDirname(__filename);",
  },
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'warning',
})

// Stage the native node-pty runtime next to the bundled server.
const requireFromWorkspace = createRequire(path.join(repoRoot, 'packages/workspace/package.json'))
const nodePtyEntry = fs.realpathSync(requireFromWorkspace.resolve('node-pty'))
const nodePtyRoot = path.resolve(path.dirname(nodePtyEntry), '..')

if (process.platform === 'win32') {
  // Windows: use node-pty's N-API prebuilds (ABI-stable across Node/Electron) and copy the
  // companion worker/helper scripts that node-pty loads via __dirname at runtime.
  const prebuildSource = path.join(nodePtyRoot, `prebuilds/win32-${process.arch}`)
  if (!fs.existsSync(prebuildSource)) {
    console.error(`Missing node-pty prebuilds for win32-${process.arch}: ${prebuildSource}`)
    process.exit(1)
  }
  const prebuildDest = path.join(resourcesDir, `server/prebuilds/win32-${process.arch}`)
  fs.mkdirSync(path.dirname(prebuildDest), { recursive: true })
  fs.cpSync(prebuildSource, prebuildDest, { recursive: true, preserveTimestamps: true })
  fs.mkdirSync(path.join(resourcesDir, 'server/worker'), { recursive: true })
  fs.cpSync(path.join(nodePtyRoot, 'lib/worker'), path.join(resourcesDir, 'server/worker'), {
    recursive: true,
    preserveTimestamps: true,
  })
  fs.mkdirSync(path.join(resourcesDir, 'server/shared'), { recursive: true })
  fs.copyFileSync(
    path.join(nodePtyRoot, 'lib/shared/conout.js'),
    path.join(resourcesDir, 'server/shared/conout.js'),
  )
  fs.copyFileSync(
    path.join(nodePtyRoot, 'lib/conpty_console_list_agent.js'),
    path.join(resourcesDir, 'server/conpty_console_list_agent.js'),
  )
  fs.copyFileSync(
    path.join(nodePtyRoot, 'lib/utils.js'),
    path.join(resourcesDir, 'server/utils.js'),
  )
  fs.rmSync(path.join(resourcesDir, 'server/package.json'), { force: true })
} else {
  const nodePtyDest = path.join(resourcesDir, 'server/node_modules/node-pty')
  fs.mkdirSync(path.dirname(nodePtyDest), { recursive: true })
  const copyInto = (relative) => {
    const source = path.join(nodePtyRoot, relative)
    if (!fs.existsSync(source)) return
    const destination = path.join(nodePtyDest, relative)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.cpSync(source, destination, { recursive: true, preserveTimestamps: true })
  }
  for (const entry of [
    'package.json',
    'LICENSE',
    'binding.gyp',
    'lib',
    'src',
    'deps',
    'third_party',
    'scripts',
  ]) {
    copyInto(entry)
  }

  // node-gyp needs node-addon-api headers while compiling.
  const nodeAddonApiSource = path.join(path.dirname(nodePtyRoot), 'node-addon-api')
  if (fs.existsSync(nodeAddonApiSource)) {
    fs.cpSync(
      fs.realpathSync(nodeAddonApiSource),
      path.join(nodePtyDest, 'node_modules/node-addon-api'),
      { recursive: true, preserveTimestamps: true },
    )
  }

  // Rebuild node-pty against the Electron binary's Node ABI: the packaged Host runs with
  // ELECTRON_RUN_AS_NODE=1, whose native module ABI differs from the system Node 24 ABI.
  const requireFromDesktop = createRequire(path.join(repoRoot, 'apps/desktop/package.json'))
  const electronPackage = requireFromDesktop('electron/package.json')
  const electronVersion = electronPackage.version
  const { rebuild } = await import('@electron/rebuild')
  await rebuild({
    buildPath: path.join(resourcesDir, 'server'),
    electronVersion,
    onlyModules: ['node-pty'],
    force: true,
    buildFromSource: true,
  })
  const ptyNode = path.join(nodePtyDest, 'build/Release/pty.node')
  if (!fs.existsSync(ptyNode)) {
    console.error(`node-pty rebuild did not produce ${ptyNode}`)
    process.exit(1)
  }
  // node-pty is bundled into server/main.mjs; place its native artifacts where the bundled
  // loader resolves them relative to main.mjs (<server>/build/Release and prebuilds/<platform-arch>).
  const nativeReleaseDest = path.join(resourcesDir, 'server/build/Release')
  fs.mkdirSync(nativeReleaseDest, { recursive: true })
  for (const entry of fs.readdirSync(path.join(nodePtyDest, 'build/Release'))) {
    const source = path.join(nodePtyDest, 'build/Release', entry)
    if (fs.statSync(source).isFile()) {
      fs.copyFileSync(source, path.join(nativeReleaseDest, entry))
    }
  }
  const nativePrebuildSource = path.join(
    nodePtyDest,
    `prebuilds/${process.platform}-${process.arch}`,
  )
  if (fs.existsSync(nativePrebuildSource)) {
    const nativePrebuildDest = path.join(
      resourcesDir,
      `server/prebuilds/${process.platform}-${process.arch}`,
    )
    fs.mkdirSync(nativePrebuildDest, { recursive: true })
    for (const entry of fs.readdirSync(nativePrebuildSource)) {
      const source = path.join(nativePrebuildSource, entry)
      if (fs.statSync(source).isFile()) {
        fs.copyFileSync(source, path.join(nativePrebuildDest, entry))
      }
    }
  }
  for (const helper of [
    path.join(nativeReleaseDest, 'spawn-helper'),
    path.join(resourcesDir, `server/prebuilds/${process.platform}-${process.arch}/spawn-helper`),
  ]) {
    if (fs.existsSync(helper)) {
      try {
        fs.chmodSync(helper, fs.statSync(helper).mode | 0o111)
      } catch {
        // ignore chmod errors on platforms without executable bits
      }
    }
  }
  // Drop the temporary package metadata/node_modules tree used for electron-rebuild.
  fs.rmSync(path.join(resourcesDir, 'server/node_modules'), { recursive: true, force: true })
  fs.rmSync(path.join(resourcesDir, 'server/package.json'), { force: true })
}

const serverStat = fs.statSync(path.join(resourcesDir, 'server/main.mjs'))
const agentStat = fs.statSync(path.join(resourcesDir, 'testkit/acp-test-agent.mjs'))
console.log(
  `Desktop runtime bundle ready: server/main.mjs ${(serverStat.size / 1024).toFixed(0)} KB, testkit/acp-test-agent.mjs ${(agentStat.size / 1024).toFixed(0)} KB, node-pty ${process.platform}-${process.arch}`,
)
