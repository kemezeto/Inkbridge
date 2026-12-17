import type { EventEnvelope } from '@inkbridge/protocol'
import { SCHEMA_VERSION } from '@inkbridge/protocol'

export interface MockAgentOptions {
  sessionId?: string
  actorId?: string
  /** Next seq value assigned to the first emitted event (defaults to 1). */
  startSeq?: number
  /** Injectable clock for deterministic tests. */
  clock?: () => number
}

/**
 * Deterministic event source used by tests and benchmarks.
 * Inc 0: scripted local event emission only; process/ACP behaviour lands in Inc 2.
 */
export class MockAgent {
  readonly sessionId: string
  readonly actor: { kind: 'agent'; id: string }
  private seq: number
  private readonly clock: () => number

  constructor(options: MockAgentOptions = {}) {
    this.sessionId = options.sessionId ?? 'mock-session'
    this.actor = { kind: 'agent', id: options.actorId ?? 'mock-agent' }
    this.seq = (options.startSeq ?? 1) - 1
    this.clock = options.clock ?? Date.now
  }

  get lastSeq(): number {
    return this.seq
  }

  emit<TPayload>(type: string, payload: TPayload): EventEnvelope<TPayload> {
    this.seq += 1
    return {
      id: `evt-${this.sessionId}-${this.seq}`,
      sessionId: this.sessionId,
      seq: this.seq,
      ts: this.clock(),
      actor: this.actor,
      type,
      schema: SCHEMA_VERSION,
      payload,
    }
  }

  emitDelta(text: string): EventEnvelope<{ text: string }> {
    return this.emit('message.delta', { text })
  }

  emitMessageCompleted(text: string): EventEnvelope<{ text: string }> {
    return this.emit('message.completed', { text })
  }

  emitTurnCompleted(stopReason = 'end_turn'): EventEnvelope<{ stopReason: string }> {
    return this.emit('turn.completed', { stopReason })
  }
}

/**
 * Asserts that event seq numbers are strictly contiguous starting at `startAt` (default 1).
 * Throws with a descriptive message on the first gap or duplicate.
 */
export function assertSeqContiguous(
  events: ReadonlyArray<Pick<EventEnvelope, 'seq'>>,
  startAt = 1,
): void {
  let expected = startAt
  for (const event of events) {
    if (event.seq !== expected) {
      throw new Error(`event seq not contiguous: expected ${expected}, got ${event.seq}`)
    }
    expected += 1
  }
}
