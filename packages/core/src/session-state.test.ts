import { describe, expect, it } from 'vitest'
import { allowedTransitions, canTransition, SESSION_STATES } from './session-state'

describe('session state machine', () => {
  it('covers every protocol session state', () => {
    expect(SESSION_STATES).toHaveLength(10)
  })

  it('allows the documented happy path transitions', () => {
    expect(canTransition('created', 'starting')).toBe(true)
    expect(canTransition('starting', 'idle')).toBe(true)
    expect(canTransition('idle', 'running')).toBe(true)
    expect(canTransition('running', 'awaiting_permission')).toBe(true)
    expect(canTransition('awaiting_permission', 'running')).toBe(true)
    expect(canTransition('running', 'idle')).toBe(true)
    expect(canTransition('idle', 'ended')).toBe(true)
    expect(canTransition('ended', 'archived')).toBe(true)
    expect(canTransition('archived', 'idle')).toBe(true)
  })

  it('supports failure/pause paths', () => {
    expect(canTransition('starting', 'failed')).toBe(true)
    expect(canTransition('running', 'failed')).toBe(true)
    expect(canTransition('awaiting_input', 'failed')).toBe(true)
    expect(canTransition('running', 'paused')).toBe(true)
    expect(canTransition('paused', 'idle')).toBe(true)
    expect(canTransition('failed', 'ended')).toBe(true)
  })

  it('rejects invalid transitions', () => {
    expect(canTransition('created', 'idle')).toBe(false)
    expect(canTransition('ended', 'running')).toBe(false)
    expect(canTransition('archived', 'running')).toBe(false)
    expect(canTransition('failed', 'idle')).toBe(false)
    expect(canTransition('idle', 'archived')).toBe(false)
    expect(allowedTransitions('ended')).toEqual(['archived'])
  })
})
