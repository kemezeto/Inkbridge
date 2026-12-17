import type { AccessError } from '@inkbridge/protocol'

export class AccessMethodError extends Error {
  readonly code: string
  readonly details: unknown

  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'AccessMethodError'
    this.code = code
    this.details = details
  }
}

export function toAccessError(error: unknown): AccessError {
  if (error instanceof AccessMethodError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
    }
  }
  if (error instanceof Error) {
    return { code: 'internal_error', message: error.message }
  }
  return { code: 'internal_error', message: String(error) }
}
