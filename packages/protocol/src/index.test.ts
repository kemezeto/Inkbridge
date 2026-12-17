import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, SCHEMA_VERSION } from './index'

describe('protocol constants', () => {
  it('exposes initial schema and protocol versions as positive integers', () => {
    expect(Number.isInteger(SCHEMA_VERSION)).toBe(true)
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true)
    expect(SCHEMA_VERSION).toBeGreaterThan(0)
    expect(PROTOCOL_VERSION).toBeGreaterThan(0)
  })
})
