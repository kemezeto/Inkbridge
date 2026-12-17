import { CLIENT_SDK_PACKAGE, SUPPORTED_PROTOCOL_VERSION } from '@inkbridge/client-sdk'
import { PROTOCOL_VERSION } from '@inkbridge/protocol'

export const UI_PACKAGE = '@inkbridge/ui'

/** Skeleton status descriptor used by the placeholder web app in Inc 0. */
export const UI_SKELETON_INFO = {
  uiPackage: UI_PACKAGE,
  clientSdkPackage: CLIENT_SDK_PACKAGE,
  protocolVersion: PROTOCOL_VERSION,
  supportedProtocolVersion: SUPPORTED_PROTOCOL_VERSION,
} as const
