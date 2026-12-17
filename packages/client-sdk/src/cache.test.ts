import type { EventEnvelope } from '@inkbridge/protocol'
import { describe, expect, it } from 'vitest'
import { IncrementalSessionCache } from './cache'

function event(seq: number, type = 'message.delta'): EventEnvelope {
  return {
    id: `e${seq}`,
    sessionId: 's1',
    seq,
    ts: 1000 + seq,
    actor: { kind: 'agent', id: 'a1' },
    type,
    schema: 1,
    payload: { text: `chunk-${seq}` },
  }
}

describe('IncrementalSessionCache', () => {
  it('applies ordered events, dedupes duplicates and keeps them sorted', () => {
    const cache = new IncrementalSessionCache('s1')
    expect(cache.lastSeq).toBe(0)
    expect(cache.apply(event(1)).applied).toBe(true)
    expect(cache.apply(event(2)).applied).toBe(true)
    expect(cache.apply(event(2))).toEqual({ applied: false, duplicate: true, gap: false })
    expect(cache.lastSeq).toBe(2)
    expect(cache.size).toBe(2)
    expect(cache.getEvents().map((e) => e.seq)).toEqual([1, 2])
    expect(cache.lastEvent()?.seq).toBe(2)
    expect(cache.hasGap()).toBe(false)
  })

  it('detects gaps and fills them when missing events arrive out of order', () => {
    const cache = new IncrementalSessionCache('s1')
    expect(cache.apply(event(1)).gap).toBe(false)
    const gap = cache.apply(event(4))
    expect(gap).toEqual({ applied: true, duplicate: false, gap: true })
    expect(cache.lastSeq).toBe(4)
    expect(cache.missingSequences()).toEqual([2, 3])
    expect(cache.applyMany([event(3), event(2), event(4)])).toEqual([event(3), event(2)])
    expect(cache.hasGap()).toBe(false)
    expect(cache.missingSequences()).toEqual([])
    expect(cache.getEvents().map((e) => e.seq)).toEqual([1, 2, 3, 4])
    expect(cache.getEvent(3)?.seq).toBe(3)
  })

  it('resets state', () => {
    const cache = new IncrementalSessionCache('s1')
    cache.applyMany([event(1), event(3)])
    cache.reset()
    expect(cache.lastSeq).toBe(0)
    expect(cache.size).toBe(0)
    expect(cache.hasGap()).toBe(false)
  })
})
