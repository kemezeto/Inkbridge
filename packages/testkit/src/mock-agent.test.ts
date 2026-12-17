import { describe, expect, it } from 'vitest'
import { assertSeqContiguous, MockAgent } from './mock-agent'

describe('MockAgent', () => {
  it('emits deterministic contiguous events with injected clock', () => {
    let tick = 1000
    const agent = new MockAgent({
      sessionId: 's1',
      clock: () => {
        tick += 5
        return tick
      },
    })
    const events = [
      agent.emit('turn.started', {}),
      agent.emitDelta('hel'),
      agent.emitDelta('lo'),
      agent.emitMessageCompleted('hello'),
      agent.emitTurnCompleted(),
    ]
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
    expect(events.map((e) => e.ts)).toEqual([1005, 1010, 1015, 1020, 1025])
    expect(events[1]?.type).toBe('message.delta')
    expect(events[4]?.payload).toEqual({ stopReason: 'end_turn' })
    expect(() => assertSeqContiguous(events)).not.toThrow()
  })

  it('detects gaps and duplicates', () => {
    const agent = new MockAgent()
    const a = agent.emitDelta('a')
    agent.emitDelta('b')
    const c = agent.emitDelta('c')
    expect(() => assertSeqContiguous([a, c])).toThrow(/expected 2, got 3/)
    expect(() => assertSeqContiguous([a, a])).toThrow(/expected 2, got 1/)
  })
})
