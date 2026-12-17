import { PROTOCOL_VERSION } from '@inkbridge/protocol'

export const CLIENT_SDK_PACKAGE = '@inkbridge/client-sdk'
export const SUPPORTED_PROTOCOL_VERSION = PROTOCOL_VERSION

export type { CacheApplyResult } from './cache.js'
export { IncrementalSessionCache } from './cache.js'
export type {
  AccessClientOptions,
  AccessClientState,
  AccessSubscription,
  AccessTerminalSubscription,
  RequestOptions,
  SubscribeOptions,
  TerminalSubscribeOptions,
} from './client.js'
export { AccessClient, AccessClientError } from './client.js'
export type { WebSocketFactory, WebSocketLike } from './websocket-transport.js'
export { WebSocketTransport } from './websocket-transport.js'
