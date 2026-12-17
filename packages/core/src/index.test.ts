import { describe, expect, it } from 'vitest'
import * as core from './index'

describe('core exports', () => {
  it('exposes the package marker and session engine API', () => {
    expect(core.CORE_PACKAGE).toBe('@inkbridge/core')
    expect(typeof core.SessionEngine).toBe('function')
    expect(typeof core.canTransition).toBe('function')
    expect(typeof core.evaluatePermission).toBe('function')
    expect(typeof core.buildSessionProjection).toBe('function')
  })
})
