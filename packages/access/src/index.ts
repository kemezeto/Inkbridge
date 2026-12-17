export const ACCESS_PACKAGE = '@inkbridge/access'

export type {
  AccessMethodHandler,
  AccessRequestContext,
  AccessServerOptions,
} from './access-server.js'
export { AccessServer } from './access-server.js'
export { AccessMethodError, toAccessError } from './errors.js'
export { LineDecoder } from './line-decoder.js'
export { LocalSocketTransport } from './local-socket-transport.js'
