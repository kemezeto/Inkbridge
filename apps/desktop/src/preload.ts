import { contextBridge } from 'electron'

// Minimal preload surface: the renderer talks to the Host exclusively through the loopback
// Web gateway using the shared client SDK. No Node APIs are exposed to the renderer.
contextBridge.exposeInMainWorld('inkbridge', {
  platform: process.platform,
})
