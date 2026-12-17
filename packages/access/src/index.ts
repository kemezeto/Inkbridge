import type { AccessClientMessage, AccessServerMessage } from '@inkbridge/protocol'

export const ACCESS_PACKAGE = '@inkbridge/access'

/** Skeleton message union aliases; transport implementation lands in Inc 4. */
export type ClientFrame = AccessClientMessage
export type ServerFrame = AccessServerMessage
