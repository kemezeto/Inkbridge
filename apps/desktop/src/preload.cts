// Sandboxed Electron preload scripts must be CommonJS (package.json is type=module, so this
// source is .cts -> dist/preload.cjs). Minimal surface: expose only the platform string; the
// renderer talks to the Host exclusively through the loopback Web gateway via client-sdk.
const { contextBridge } = require('electron') as typeof import('electron')

contextBridge.exposeInMainWorld('inkbridge', {
  platform: process.platform,
})
