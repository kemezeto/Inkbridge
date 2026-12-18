import { type AccessClient, AccessClientError, type AccessClientState } from '@inkbridge/client-sdk'
import type { EventEnvelope } from '@inkbridge/protocol'
import {
  Banner,
  buildTimeline,
  ChangeSetPanel,
  type ChangeSetSummaryView,
  connectionStateLabel,
  deriveSessionState,
  EmptyState,
  type FileEntryView,
  FilePanel,
  GitPanel,
  type GitStatusView,
  LoadingBlock,
  type PermissionDecisionValue,
  SessionList,
  SessionStateBadge,
  type SessionSummaryView,
  SessionTimeline,
  type TerminalInfoView,
  TerminalPanel,
} from '@inkbridge/ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createHostClient, fetchClientConfig } from './api'

type PanelTab = 'changes' | 'files' | 'git' | 'terminal'
type BootState = 'loading' | 'ready' | 'error'

interface SessionDetail {
  session: SessionSummaryView
}

function errorMessage(error: unknown): string {
  if (error instanceof AccessClientError) return `${error.message}（${error.code}）`
  return error instanceof Error ? error.message : String(error)
}

export function App() {
  const clientRef = useRef<AccessClient | null>(null)
  const subscriptionRef = useRef<{ unsubscribe(): void } | null>(null)
  const activeSessionRef = useRef<string | null>(null)
  const [bootState, setBootState] = useState<BootState>('loading')
  const [bootError, setBootError] = useState<string | null>(null)
  const [connectionState, setConnectionState] = useState<AccessClientState>('disconnected')
  const [error, setError] = useState<string | null>(null)
  const [sessions, setSessions] = useState<SessionSummaryView[]>([])
  const [availableAgents, setAvailableAgents] = useState<string[]>([])
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [activeSession, setActiveSession] = useState<SessionSummaryView | null>(null)
  const [events, setEvents] = useState<EventEnvelope[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [creating, setCreating] = useState(false)
  const [resolvingRequestId, setResolvingRequestId] = useState<string | null>(null)

  const [panelTab, setPanelTab] = useState<PanelTab>('changes')
  const [changeSet, setChangeSet] = useState<ChangeSetSummaryView | null>(null)
  const [selectedChangeFile, setSelectedChangeFile] = useState<string | null>(null)
  const [diff, setDiff] = useState('')
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [panelBusy, setPanelBusy] = useState(false)

  const [filesDir, setFilesDir] = useState('.')
  const [fileEntries, setFileEntries] = useState<FileEntryView[]>([])
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [fileContent, setFileContent] = useState('')
  const [filesError, setFilesError] = useState<string | null>(null)

  const [gitStatus, setGitStatus] = useState<GitStatusView | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)

  const timeline = useMemo(() => buildTimeline(events), [events])
  const sessionState = useMemo(() => deriveSessionState(events), [events])

  const refreshSessions = useCallback(async () => {
    const client = clientRef.current
    if (!client) return
    try {
      const list = await client.request<SessionSummaryView[]>('session.list')
      setSessions(list)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [])

  const refreshChangeSet = useCallback(async (sessionId: string) => {
    const client = clientRef.current
    if (!client) return
    try {
      const summary = await client.request<ChangeSetSummaryView | null>('changeSet.summary', {
        sessionId,
      })
      setChangeSet(summary)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [])

  const loadDiff = useCallback(async (sessionId: string, filePath: string) => {
    const client = clientRef.current
    if (!client) return
    setLoadingDiff(true)
    try {
      const result = await client.request<{ patch: string }>('changeSet.diff', {
        sessionId,
        path: filePath,
      })
      setDiff(result.patch)
    } catch (err) {
      setError(errorMessage(err))
      setDiff('')
    } finally {
      setLoadingDiff(false)
    }
  }, [])

  const refreshFiles = useCallback(async (dir: string) => {
    const client = clientRef.current
    if (!client) return
    setFilesError(null)
    try {
      const entries = await client.request<FileEntryView[]>('workspace.files.list', { dir })
      setFileEntries(entries)
      setFilesDir(dir)
    } catch (err) {
      setFilesError(errorMessage(err))
    }
  }, [])

  const refreshGit = useCallback(async () => {
    const client = clientRef.current
    if (!client) return
    setGitError(null)
    try {
      const status = await client.request<GitStatusView>('git.status')
      setGitStatus(status)
    } catch (err) {
      setGitError(errorMessage(err))
    }
  }, [])

  const openFile = useCallback(async (filePath: string) => {
    const client = clientRef.current
    if (!client) return
    setSelectedFile(filePath)
    try {
      const result = await client.request<{ content: string }>('workspace.files.read', {
        path: filePath,
      })
      setFileContent(result.content)
      setFilesError(null)
    } catch (err) {
      setFileContent('')
      setFilesError(errorMessage(err))
    }
  }, [])

  const selectSession = useCallback(
    async (sessionId: string) => {
      const client = clientRef.current
      if (!client) return
      subscriptionRef.current?.unsubscribe()
      subscriptionRef.current = null
      activeSessionRef.current = sessionId
      setActiveSessionId(sessionId)
      setEvents([])
      setSelectedChangeFile(null)
      setDiff('')
      setChangeSet(null)
      setSelectedFile(null)
      setFileContent('')
      setFilesDir('.')
      setError(null)
      try {
        const detail = await client.request<SessionDetail>('session.get', { sessionId })
        setActiveSession(detail.session)
        const history = await client.request<EventEnvelope[]>('session.events', {
          sessionId,
          afterSeq: 0,
          limit: 10_000,
        })
        if (activeSessionRef.current !== sessionId) return
        setEvents(history)
        const lastSeq = history.at(-1)?.seq ?? 0
        const subscription = await client.subscribe(sessionId, {
          fromSeq: lastSeq,
          onEvent: (event) => {
            if (activeSessionRef.current !== sessionId) return
            setEvents((previous) => [...previous, event])
            if (event.type === 'change_set.updated') void refreshChangeSet(sessionId)
            if (
              event.type === 'session.status_changed' ||
              event.type === 'session.ended' ||
              event.type === 'turn.completed'
            ) {
              void refreshSessions()
            }
          },
        })
        if (activeSessionRef.current !== sessionId) {
          subscription.unsubscribe()
          return
        }
        subscriptionRef.current = subscription
        await Promise.all([refreshChangeSet(sessionId), refreshFiles('.'), refreshGit()])
      } catch (err) {
        setError(errorMessage(err))
      }
    },
    [refreshChangeSet, refreshFiles, refreshGit, refreshSessions],
  )

  useEffect(() => {
    let cancelled = false
    let client: AccessClient | null = null
    void (async () => {
      try {
        const config = await fetchClientConfig()
        if (cancelled) return
        client = createHostClient(config)
        clientRef.current = client
        client.onStateChange((state) => {
          if (!cancelled) setConnectionState(state)
        })
        client.onError((clientError) => {
          if (!cancelled) setError(`${clientError.message}（${clientError.code}）`)
        })
        await client.connect()
        if (cancelled) return
        setConnectionState(client.state)
        setBootState('ready')
        const list = await client.request<SessionSummaryView[]>('session.list')
        if (cancelled) return
        setSessions(list)
        try {
          const agentList = await client.request<{ agents: string[]; defaultAgentId?: string }>(
            'agent.list',
          )
          if (!cancelled) {
            setAvailableAgents(agentList.agents)
            setSelectedAgentId(agentList.defaultAgentId ?? agentList.agents[0] ?? null)
          }
        } catch {
          // older/custom Hosts may not implement agent.list
        }
        if (list[0]) void selectSession(list[0].id)
      } catch (err) {
        if (!cancelled) {
          setBootState('error')
          setBootError(errorMessage(err))
        }
      }
    })()
    return () => {
      cancelled = true
      subscriptionRef.current?.unsubscribe()
      subscriptionRef.current = null
      void client?.close()
      clientRef.current = null
    }
  }, [selectSession])

  const createSession = async () => {
    const client = clientRef.current
    if (!client) return
    setCreating(true)
    setError(null)
    try {
      const started = await client.request<{ session: SessionSummaryView }>('session.start', {
        title: '新会话',
        ...(selectedAgentId ? { agentId: selectedAgentId } : {}),
      })
      await refreshSessions()
      await selectSession(started.session.id)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setCreating(false)
    }
  }

  const sendPrompt = async () => {
    const client = clientRef.current
    const sessionId = activeSessionId
    const text = input.trim()
    if (!client || !sessionId || text.length === 0 || sending) return
    setSending(true)
    setError(null)
    setInput('')
    try {
      await client.request('session.prompt', { sessionId, text })
      await refreshSessions()
      if (activeSessionRef.current === sessionId) {
        const detail = await client.request<SessionDetail>('session.get', { sessionId })
        setActiveSession(detail.session)
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSending(false)
    }
  }

  const resolvePermission = async (requestId: string, decision: PermissionDecisionValue) => {
    const client = clientRef.current
    if (!client) return
    setResolvingRequestId(requestId)
    setError(null)
    try {
      await client.request('permission.resolve', { requestId, decision })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setResolvingRequestId(null)
    }
  }

  const selectChangeFile = async (filePath: string) => {
    if (!activeSessionId) return
    setSelectedChangeFile(filePath)
    await loadDiff(activeSessionId, filePath)
  }

  const updateChangeFile = async (action: 'accept' | 'discard') => {
    const client = clientRef.current
    const sessionId = activeSessionId
    const filePath = selectedChangeFile
    if (!client || !sessionId || !filePath) return
    setPanelBusy(true)
    setError(null)
    try {
      const summary = await client.request<ChangeSetSummaryView>(
        action === 'accept' ? 'changeSet.accept' : 'changeSet.discard',
        { sessionId, path: filePath },
      )
      setChangeSet(summary)
      await loadDiff(sessionId, filePath)
      await refreshGit()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPanelBusy(false)
    }
  }

  const gitAction = async (action: () => Promise<unknown>) => {
    setPanelBusy(true)
    setGitError(null)
    try {
      await action()
      await refreshGit()
    } catch (err) {
      setGitError(errorMessage(err))
    } finally {
      setPanelBusy(false)
    }
  }

  if (bootState === 'loading') {
    return (
      <div className="ib-app">
        <header className="ib-topbar">
          <span className="ib-topbar-title">Inkbridge</span>
        </header>
        <LoadingBlock label="正在连接 Inkbridge Host…" />
      </div>
    )
  }

  if (bootState === 'error') {
    return (
      <div className="ib-app">
        <header className="ib-topbar">
          <span className="ib-topbar-title">Inkbridge</span>
        </header>
        <div className="ib-panel-body">
          <Banner tone="danger">无法连接 Host：{bootError}</Banner>
          <EmptyState
            title="请通过 Host 提供的地址打开本页面"
            hint="Inkbridge Web 客户端需要由本地 Host 提供连接配置。"
          />
        </div>
      </div>
    )
  }

  const parentDir = filesDir === '.' ? '.' : filesDir.split('/').slice(0, -1).join('/') || '.'

  return (
    <div className="ib-app">
      <header className="ib-topbar">
        <span className="ib-topbar-title">Inkbridge</span>
        <span className="ib-topbar-meta">
          <span>{connectionStateLabel(connectionState)}</span>
          {activeSessionId ? <span>会话：{activeSessionId.slice(0, 8)}</span> : null}
        </span>
      </header>
      {connectionState !== 'connected' ? (
        <Banner tone={connectionState === 'reconnecting' ? 'warning' : 'danger'}>
          {connectionStateLabel(connectionState)}
        </Banner>
      ) : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <div className="ib-workbench">
        <SessionList
          sessions={sessions}
          activeSessionId={activeSessionId}
          creating={creating}
          onSelect={(id) => void selectSession(id)}
          onCreate={() => void createSession()}
          agents={availableAgents}
          selectedAgentId={selectedAgentId}
          onSelectAgent={(agentId) => setSelectedAgentId(agentId)}
        />
        <main className="ib-main">
          <div className="ib-session-header">
            <span className="ib-session-title">
              {activeSession?.title ?? activeSessionId ?? '未选择会话'}
            </span>
            {activeSessionId ? (
              <span className="ib-topbar-meta">
                <SessionStateBadge state={sessionState} />
              </span>
            ) : null}
          </div>
          {activeSessionId ? (
            <>
              <SessionTimeline
                items={timeline}
                resolvingRequestId={resolvingRequestId}
                onResolvePermission={(requestId, decision) =>
                  void resolvePermission(requestId, decision)
                }
              />
              <div className="ib-composer">
                <textarea
                  aria-label="输入提示"
                  placeholder={
                    sessionState === 'idle'
                      ? '向 Agent 发送提示…（Enter 发送，Shift+Enter 换行）'
                      : '会话当前不可发送提示'
                  }
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      void sendPrompt()
                    }
                  }}
                />
                <button
                  type="button"
                  className="ib-button ib-button-primary"
                  disabled={sessionState !== 'idle' || sending || input.trim().length === 0}
                  onClick={() => void sendPrompt()}
                >
                  {sending ? '运行中…' : '发送'}
                </button>
              </div>
            </>
          ) : (
            <EmptyState title="选择或新建一个会话" hint="从左侧选择会话，或点击“新建会话”。" />
          )}
        </main>
        <aside className="ib-context" aria-label="上下文面板">
          <div className="ib-tabs" role="tablist">
            {(
              [
                ['changes', '变更集'],
                ['files', '文件'],
                ['git', 'Git'],
                ['terminal', '终端'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                className="ib-tab"
                aria-selected={panelTab === key}
                onClick={() => setPanelTab(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {activeSessionId ? (
            panelTab === 'changes' ? (
              <ChangeSetPanel
                summary={changeSet}
                {...(selectedChangeFile !== null ? { selectedPath: selectedChangeFile } : {})}
                diff={diff}
                busy={panelBusy}
                loadingDiff={loadingDiff}
                onSelect={(path) => void selectChangeFile(path)}
                onAccept={() => void updateChangeFile('accept')}
                onDiscard={() => void updateChangeFile('discard')}
                onRefresh={() => void refreshChangeSet(activeSessionId)}
              />
            ) : panelTab === 'files' ? (
              <FilePanel
                currentDir={filesDir}
                entries={fileEntries}
                {...(selectedFile !== null ? { selectedPath: selectedFile } : {})}
                content={fileContent}
                error={filesError}
                onOpenDir={(dir) => void refreshFiles(dir)}
                onOpenFile={(path) => void openFile(path)}
                onUp={() => void refreshFiles(parentDir)}
              />
            ) : panelTab === 'git' ? (
              <GitPanel
                status={gitStatus}
                busy={panelBusy}
                error={gitError}
                onRefresh={() => void refreshGit()}
                onStage={(paths) =>
                  void gitAction(() =>
                    clientRef.current
                      ? clientRef.current.request('git.stage', paths ? { paths } : {})
                      : Promise.resolve(),
                  )
                }
                onUnstage={(paths) =>
                  void gitAction(() =>
                    clientRef.current
                      ? clientRef.current.request('git.unstage', paths ? { paths } : {})
                      : Promise.resolve(),
                  )
                }
                onCommit={(message) =>
                  void gitAction(() =>
                    clientRef.current
                      ? clientRef.current.request('git.commit', {
                          message,
                          ...(activeSessionId ? { sessionId: activeSessionId } : {}),
                        })
                      : Promise.resolve(),
                  )
                }
              />
            ) : (
              <TerminalPanel
                onList={async () => {
                  const client = clientRef.current
                  if (!client) return []
                  return client.request<TerminalInfoView[]>('terminal.list')
                }}
                onCreate={async (cols, rows) => {
                  const client = clientRef.current
                  if (!client) throw new Error('未连接 Host')
                  return client.request('terminal.create', { cols, rows })
                }}
                onWrite={(terminalId, data) => {
                  const client = clientRef.current
                  if (!client) return
                  return client.request('terminal.write', { terminalId, data })
                }}
                onResize={(terminalId, cols, rows) => {
                  const client = clientRef.current
                  if (!client) return
                  return client.request('terminal.resize', { terminalId, cols, rows })
                }}
                onClose={(terminalId) => {
                  const client = clientRef.current
                  if (!client) return Promise.resolve()
                  return client.request('terminal.close', { terminalId })
                }}
                onSubscribe={(terminalId, options) => {
                  const client = clientRef.current
                  if (!client) throw new Error('未连接 Host')
                  return client.subscribeTerminal(terminalId, {
                    ...(options.fromSeq !== undefined ? { fromSeq: options.fromSeq } : {}),
                    onOutput: options.onOutput,
                  })
                }}
              />
            )
          ) : (
            <EmptyState title="暂无上下文" hint="选择会话后查看变更集、文件与 Git。" />
          )}
        </aside>
      </div>
    </div>
  )
}
