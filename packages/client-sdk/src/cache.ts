import type { EventEnvelope } from '@inkbridge/protocol'

export interface CacheApplyResult {
  applied: boolean
  duplicate: boolean
  gap: boolean
}

/**
 * Incremental per-session event cache (client side): dedupes by seq, keeps events ordered,
 * and tracks missing sequence numbers when events arrive out of order or after a gap.
 */
export class IncrementalSessionCache {
  readonly sessionId: string
  private readonly events = new Map<number, EventEnvelope>()
  private readonly missing = new Set<number>()
  private highest = 0

  constructor(sessionId: string) {
    this.sessionId = sessionId
  }

  /** Highest seq observed so far (0 when empty). */
  get lastSeq(): number {
    return this.highest
  }

  get size(): number {
    return this.events.size
  }

  apply(event: EventEnvelope): CacheApplyResult {
    const seq = event.seq
    if (this.events.has(seq)) {
      return { applied: false, duplicate: true, gap: this.missing.size > 0 }
    }
    this.events.set(seq, event)
    if (seq > this.highest + 1) {
      for (let missing = this.highest + 1; missing < seq; missing += 1) {
        this.missing.add(missing)
      }
    } else if (seq <= this.highest) {
      this.missing.delete(seq)
    }
    this.missing.delete(seq)
    if (seq > this.highest) this.highest = seq
    return { applied: true, duplicate: false, gap: this.missing.size > 0 }
  }

  applyMany(events: readonly EventEnvelope[]): EventEnvelope[] {
    const applied: EventEnvelope[] = []
    for (const event of events) {
      if (this.apply(event).applied) applied.push(event)
    }
    return applied
  }

  getEvents(): EventEnvelope[] {
    return [...this.events.values()].sort((a, b) => a.seq - b.seq)
  }

  getEvent(seq: number): EventEnvelope | undefined {
    return this.events.get(seq)
  }

  lastEvent(): EventEnvelope | undefined {
    return this.highest > 0 ? this.events.get(this.highest) : undefined
  }

  hasGap(): boolean {
    return this.missing.size > 0
  }

  missingSequences(): number[] {
    return [...this.missing].sort((a, b) => a - b)
  }

  reset(): void {
    this.events.clear()
    this.missing.clear()
    this.highest = 0
  }
}
