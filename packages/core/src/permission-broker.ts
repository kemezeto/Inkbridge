import type { Actor, SessionState } from '@inkbridge/protocol'
import { EVENT_TYPES, type PermissionDecision, type PermissionSubject } from './events.js'
import {
  evaluatePermission,
  type PermissionEvaluation,
  type PermissionPolicy,
  type PermissionRequest,
} from './permission.js'
import type { SessionStore } from './ports.js'

export interface PermissionBrokerRequest {
  /** Structured request evaluated against the workspace policy. */
  policyRequest: PermissionRequest
  title: string
  description?: string
  subject?: PermissionSubject
  toolCallId?: string
}

export interface PermissionResolution {
  requestId: string
  decision: PermissionDecision
  decidedBy: Actor
  policyBasis: string
  /** True when the policy decided without asking a user. */
  auto: boolean
}

export interface PendingPermissionInfo {
  requestId: string
  sessionId: string
  title: string
  description?: string
  subject?: PermissionSubject
  toolCallId?: string
  requestedAt: number
  policyRequest: PermissionRequest
  evaluation: PermissionEvaluation
}

export interface PermissionBrokerOptions {
  store: Pick<SessionStore, 'append' | 'appendAudit'>
  resolvePolicy: (sessionId: string) => PermissionPolicy | Promise<PermissionPolicy>
  clock?: () => number
  idGenerator?: () => string
  /** Actor recorded for policy-decided requests (default host). */
  autoActor?: Actor
  /**
   * Called after a request enters or leaves the pending (user approval) state.
   * `pendingCount` is the number of unresolved pending requests for the session.
   */
  onPendingCountChange?: (
    sessionId: string,
    pendingCount: number,
    requestId: string,
  ) => void | Promise<void>
}

export interface SessionTransitionPort {
  getSession(id: string): Promise<{ state: SessionState }>
  transition(id: string, to: SessionState, reason?: string): Promise<unknown>
}

/**
 * Bridges PermissionBroker pending-count changes to session state transitions
 * (running <-> awaiting_permission), as described in docs/04 section 1.1.
 * Transition errors are ignored (best effort) so permission delivery never blocks on state sync.
 */
export function createPendingPermissionTransitionHandler(
  engine: SessionTransitionPort,
): (sessionId: string, pendingCount: number) => Promise<void> {
  return async (sessionId, pendingCount) => {
    try {
      const session = await engine.getSession(sessionId)
      if (pendingCount > 0 && session.state === 'running') {
        await engine.transition(sessionId, 'awaiting_permission', 'permission requested')
      } else if (pendingCount === 0 && session.state === 'awaiting_permission') {
        await engine.transition(sessionId, 'running', 'permission resolved')
      }
    } catch {
      // best-effort state synchronization; authoritative event log is unaffected
    }
  }
}

const VALID_DECISIONS: ReadonlySet<PermissionDecision> = new Set([
  'allow_once',
  'allow_session',
  'reject_once',
  'reject_always',
  'cancelled',
])

interface PendingEntry {
  info: PendingPermissionInfo
  promise: Promise<PermissionResolution>
  settle: (resolution: PermissionResolution) => void
  /** Pending entries become visible to listPending() only after state sync hooks complete. */
  visible: boolean
  resultPromise?: Promise<PermissionResolution> | undefined
}

function describeTarget(request: PermissionRequest): string | undefined {
  if (request.kind === 'command.execute') return request.command
  if (request.path) return request.path
  if (request.target) return request.target
  return undefined
}

/**
 * Permission broker (docs/05 section 6.2, docs/12 C-4):
 * evaluates the workspace policy, records permission.requested/resolved events and audit records,
 * and waits for an explicit user decision when the policy outcome is "ask".
 * Resolving the same requestId more than once is idempotent (no duplicate events/audit).
 */
export class PermissionBroker {
  private readonly store: Pick<SessionStore, 'append' | 'appendAudit'>
  private readonly resolvePolicy: PermissionBrokerOptions['resolvePolicy']
  private readonly clock: () => number
  private readonly idGenerator: () => string
  private readonly autoActor: Actor
  private readonly onPendingCountChange: PermissionBrokerOptions['onPendingCountChange']
  private readonly pending = new Map<string, PendingEntry>()
  private readonly resolved = new Map<string, PermissionResolution>()
  private readonly maxResolvedEntries = 4096

  constructor(options: PermissionBrokerOptions) {
    this.store = options.store
    this.resolvePolicy = options.resolvePolicy
    this.clock = options.clock ?? Date.now
    this.idGenerator = options.idGenerator ?? (() => `perm-${Math.random().toString(36).slice(2)}`)
    this.autoActor = options.autoActor ?? { kind: 'host', id: 'host' }
    this.onPendingCountChange = options.onPendingCountChange
  }

  async request(sessionId: string, input: PermissionBrokerRequest): Promise<PermissionResolution> {
    const policy = await this.resolvePolicy(sessionId)
    const evaluation = evaluatePermission(policy, input.policyRequest)
    const requestId = this.idGenerator()
    const ts = this.clock()
    const requestedEvent = this.buildRequestedEvent(requestId, input, ts)
    const target = describeTarget(input.policyRequest)

    if (evaluation.decision === 'allow' || evaluation.decision === 'deny') {
      const decision: PermissionDecision =
        evaluation.decision === 'allow' ? 'allow_once' : 'reject_once'
      const resolution: PermissionResolution = {
        requestId,
        decision,
        decidedBy: this.autoActor,
        policyBasis: evaluation.reason,
        auto: true,
      }
      await this.store.append(sessionId, [
        requestedEvent,
        {
          type: EVENT_TYPES.permissionResolved,
          payload: {
            requestId,
            decision,
            decidedBy: this.autoActor,
            policyBasis: evaluation.reason,
            decidedAt: ts,
          },
          actor: this.autoActor,
          ts,
        },
      ])
      await this.store.appendAudit({
        id: this.idGenerator(),
        ts,
        actor: this.autoActor,
        action: 'permission.resolve',
        outcome: decision,
        basis: evaluation.reason,
        sessionId,
        requestId,
        ...(target !== undefined ? { target } : {}),
        details: {
          title: input.title,
          kind: input.policyRequest.kind,
          auto: true,
          decision,
          ...(evaluation.matchedRule !== undefined ? { matchedRule: evaluation.matchedRule } : {}),
        },
      })
      this.rememberResolved(requestId, resolution)
      return resolution
    }

    // policy says "ask": record the request and wait for an explicit decision
    await this.store.append(sessionId, [requestedEvent])
    const info: PendingPermissionInfo = {
      requestId,
      sessionId,
      title: input.title,
      requestedAt: ts,
      policyRequest: input.policyRequest,
      evaluation,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.toolCallId !== undefined ? { toolCallId: input.toolCallId } : {}),
    }
    let settle!: (resolution: PermissionResolution) => void
    const promise = new Promise<PermissionResolution>((resolve) => {
      settle = resolve
    })
    const entry: PendingEntry = { info, promise, settle, visible: false }
    this.pending.set(requestId, entry)
    await this.notifyPending(sessionId, requestId)
    const current = this.pending.get(requestId)
    if (current === entry) current.visible = true
    return promise
  }

  async resolve(
    requestId: string,
    decision: PermissionDecision,
    decidedBy: Actor = { kind: 'user', id: 'user' },
    policyBasisOverride?: string,
  ): Promise<PermissionResolution> {
    if (!VALID_DECISIONS.has(decision)) {
      throw new Error(`Invalid permission decision: ${String(decision)}`)
    }
    const entry = this.pending.get(requestId)
    if (!entry) {
      const existing = this.resolved.get(requestId)
      if (existing) return existing
      throw new Error(`Unknown permission request: ${requestId}`)
    }
    if (entry.resultPromise) return entry.resultPromise

    entry.resultPromise = (async () => {
      const { info } = entry
      const resolvedAt = this.clock()
      const policyBasis = policyBasisOverride ?? info.evaluation.reason
      await this.store.append(info.sessionId, [
        {
          type: EVENT_TYPES.permissionResolved,
          payload: {
            requestId,
            decision,
            decidedBy,
            policyBasis,
            decidedAt: resolvedAt,
          },
          actor: decidedBy,
          ts: resolvedAt,
        },
      ])
      const target = describeTarget(info.policyRequest)
      await this.store.appendAudit({
        id: this.idGenerator(),
        ts: resolvedAt,
        actor: decidedBy,
        action: 'permission.resolve',
        outcome: decision,
        basis: policyBasis,
        sessionId: info.sessionId,
        requestId,
        ...(target !== undefined ? { target } : {}),
        details: {
          title: info.title,
          kind: info.policyRequest.kind,
          auto: false,
          decision,
        },
      })
      this.pending.delete(requestId)
      const resolution: PermissionResolution = {
        requestId,
        decision,
        decidedBy,
        policyBasis,
        auto: false,
      }
      this.rememberResolved(requestId, resolution)
      await this.notifyPending(info.sessionId, requestId)
      entry.settle(resolution)
      return resolution
    })()

    try {
      return await entry.resultPromise
    } catch (error) {
      entry.resultPromise = undefined
      throw error
    }
  }

  listPending(sessionId?: string): PendingPermissionInfo[] {
    const result: PendingPermissionInfo[] = []
    for (const entry of this.pending.values()) {
      if (!entry.visible) continue
      if (sessionId === undefined || entry.info.sessionId === sessionId) {
        result.push(entry.info)
      }
    }
    return result
  }

  private countPending(sessionId: string): number {
    let count = 0
    for (const entry of this.pending.values()) {
      if (entry.info.sessionId === sessionId) count += 1
    }
    return count
  }

  private buildRequestedEvent(
    requestId: string,
    input: PermissionBrokerRequest,
    ts: number,
  ): { type: string; payload: unknown; actor: Actor; ts: number } {
    return {
      type: EVENT_TYPES.permissionRequested,
      payload: {
        requestId,
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.subject !== undefined ? { subject: input.subject } : {}),
        ...(input.toolCallId !== undefined ? { toolCallId: input.toolCallId } : {}),
      },
      actor: this.autoActor,
      ts,
    }
  }

  private rememberResolved(requestId: string, resolution: PermissionResolution): void {
    this.resolved.set(requestId, resolution)
    while (this.resolved.size > this.maxResolvedEntries) {
      const oldest = this.resolved.keys().next().value
      if (oldest === undefined) break
      this.resolved.delete(oldest)
    }
  }

  private async notifyPending(sessionId: string, requestId: string): Promise<void> {
    if (!this.onPendingCountChange) return
    await this.onPendingCountChange(sessionId, this.countPending(sessionId), requestId)
  }
}
