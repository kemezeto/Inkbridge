import type { SessionState } from '@inkbridge/protocol'

export const SESSION_STATES: readonly SessionState[] = [
  'created',
  'starting',
  'idle',
  'running',
  'awaiting_permission',
  'awaiting_input',
  'paused',
  'failed',
  'ended',
  'archived',
]

/**
 * Allowed state transitions (docs/04-sessions-and-data-model.md section 1.1).
 * `failed` is also reachable from active states to represent agent crash isolation (E2E-6).
 */
const TRANSITIONS: Record<SessionState, readonly SessionState[]> = {
  created: ['starting', 'ended'],
  starting: ['idle', 'failed', 'ended'],
  idle: ['running', 'paused', 'ended', 'failed'],
  running: ['idle', 'awaiting_permission', 'awaiting_input', 'paused', 'failed', 'ended'],
  awaiting_permission: ['running', 'paused', 'failed', 'ended'],
  awaiting_input: ['running', 'paused', 'failed', 'ended'],
  paused: ['idle', 'ended', 'failed'],
  failed: ['ended'],
  ended: ['archived'],
  archived: ['idle'],
}

export function canTransition(from: SessionState, to: SessionState): boolean {
  return TRANSITIONS[from].includes(to)
}

export function allowedTransitions(from: SessionState): readonly SessionState[] {
  return TRANSITIONS[from]
}

export class InvalidSessionTransitionError extends Error {
  readonly from: SessionState
  readonly to: SessionState

  constructor(from: SessionState, to: SessionState) {
    super(`Invalid session state transition: ${from} -> ${to}`)
    this.name = 'InvalidSessionTransitionError'
    this.from = from
    this.to = to
  }
}
