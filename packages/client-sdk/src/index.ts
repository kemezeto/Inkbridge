import { PROTOCOL_VERSION } from '@inkbridge/protocol'

export const CLIENT_SDK_PACKAGE = '@inkbridge/client-sdk'
export const SUPPORTED_PROTOCOL_VERSION = PROTOCOL_VERSION

/** Skeleton placeholder; connection/subscription client lands in Inc 4. */
export interface ClientSdkOptions {
  endpoint: string
}
