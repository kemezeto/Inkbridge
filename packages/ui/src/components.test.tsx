// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChangeSetPanel } from './ChangeSetPanel'
import { FilePanel } from './FilePanel'
import { GitPanel } from './GitPanel'
import { SessionList } from './SessionList'
import { SessionTimeline } from './SessionTimeline'
import type { TimelineItem } from './timeline'
import type { ChangeSetSummaryView, GitStatusView, SessionSummaryView } from './types'

afterEach(() => cleanup())

const permissionPending: TimelineItem = {
  id: 'e1',
  kind: 'permission',
  requestId: 'p1',
  title: '运行测试？',
  subject: { type: 'command', command: 'npm test', cwd: '/work/project' },
  status: 'pending',
  ts: 1,
}

describe('SessionTimeline & PermissionCard', () => {
  it('renders structured facts and calls onResolve with the selected decision', () => {
    const onResolve = vi.fn()
    render(<SessionTimeline items={[permissionPending]} onResolvePermission={onResolve} />)
    expect(screen.getByText('需要授权：运行测试？')).toBeTruthy()
    expect(screen.getByText(/命令：npm test/)).toBeTruthy()
    expect(screen.getByText(/目录：\/work\/project/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '批准一次' }))
    expect(onResolve).toHaveBeenCalledWith('p1', 'allow_once')
    fireEvent.click(screen.getByRole('button', { name: '本会话允许' }))
    expect(onResolve).toHaveBeenCalledWith('p1', 'allow_session')
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect(onResolve).toHaveBeenCalledWith('p1', 'reject_once')
  })

  it('shows resolved decision without action buttons', () => {
    const resolved: TimelineItem = {
      ...permissionPending,
      status: 'resolved',
      decision: 'reject_once',
      decidedBy: { kind: 'user', id: 'u1' },
      policyBasis: 'workspace_write',
    }
    render(<SessionTimeline items={[resolved]} />)
    expect(screen.getByText('已拒绝')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '批准一次' })).toBeNull()
  })

  it('renders messages, tools, plan and empty state', () => {
    const items: TimelineItem[] = [
      { id: '1', kind: 'user', text: '你好', ts: 1 },
      { id: '2', kind: 'assistant', text: '处理中', completed: false, ts: 2 },
      {
        id: '3',
        kind: 'tool',
        toolCallId: 't1',
        name: 'shell',
        title: 'Run tests',
        status: 'completed',
        output: 'ok',
        ts: 3,
      },
      { id: '4', kind: 'plan', steps: [{ title: 'Step A', status: 'pending' }], ts: 4 },
    ]
    render(<SessionTimeline items={items} />)
    expect(screen.getByText('你好')).toBeTruthy()
    expect(screen.getByText('处理中')).toBeTruthy()
    expect(screen.getByText('Run tests')).toBeTruthy()
    expect(screen.getByText('Step A（pending）')).toBeTruthy()
    cleanup()
    render(<SessionTimeline items={[]} />)
    expect(screen.getByText('暂无消息')).toBeTruthy()
  })
})

describe('ChangeSetPanel', () => {
  const summary: ChangeSetSummaryView = {
    changeSetId: 'cs1',
    sessionId: 's1',
    status: 'open',
    fileCount: 2,
    additions: 3,
    deletions: 1,
    files: [
      {
        path: 'src/a.txt',
        change: 'modified',
        baselineHash: 'a',
        currentHash: 'b',
        review: 'pending',
        additions: 2,
        deletions: 1,
        binary: false,
      },
      {
        path: 'b.txt',
        change: 'added',
        baselineHash: null,
        currentHash: 'c',
        review: 'pending',
        additions: 1,
        deletions: 0,
        binary: false,
      },
    ],
  }

  it('lists files, shows diff and triggers accept/discard/select', async () => {
    const onSelect = vi.fn()
    const onAccept = vi.fn()
    const onDiscard = vi.fn()
    render(
      <ChangeSetPanel
        summary={summary}
        selectedPath="src/a.txt"
        diff={'--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old\n+new\n'}
        onSelect={onSelect}
        onAccept={onAccept}
        onDiscard={onDiscard}
      />,
    )
    expect(screen.getByText(/共 2 个文件 · \+3 \/ -1/)).toBeTruthy()
    expect(await screen.findByText('+new')).toBeTruthy()
    expect(await screen.findByText('-old')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /b\.txt/ }))
    expect(onSelect).toHaveBeenCalledWith('b.txt')
    fireEvent.click(screen.getByRole('button', { name: '接受变更' }))
    expect(onAccept).toHaveBeenCalledWith('src/a.txt')
    fireEvent.click(screen.getByRole('button', { name: '丢弃变更' }))
    expect(onDiscard).toHaveBeenCalledWith('src/a.txt')
  })

  it('shows empty state when no changes', () => {
    render(<ChangeSetPanel summary={null} />)
    expect(screen.getByText('暂无变更')).toBeTruthy()
  })
})

describe('FilePanel, GitPanel, SessionList', () => {
  it('shows an agent selector for multi-agent hosts and reports selection', () => {
    const onSelectAgent = vi.fn()
    render(
      <SessionList
        sessions={[]}
        agents={['alpha', 'beta']}
        selectedAgentId="alpha"
        onSelectAgent={onSelectAgent}
      />,
    )
    const select = screen.getByLabelText('选择 Agent') as HTMLSelectElement
    expect(select.value).toBe('alpha')
    fireEvent.change(select, { target: { value: 'beta' } })
    expect(onSelectAgent).toHaveBeenCalledWith('beta')
  })

  it('renders file entries and invokes handlers', async () => {
    const onOpenDir = vi.fn()
    const onOpenFile = vi.fn()
    render(
      <FilePanel
        currentDir="."
        entries={[
          { path: 'src', type: 'directory' },
          { path: 'README.md', type: 'file', size: 12 },
        ]}
        selectedPath="README.md"
        content="# hello"
        onOpenDir={onOpenDir}
        onOpenFile={onOpenFile}
      />,
    )
    expect(await screen.findByText('# hello')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /📁 src/ }))
    expect(onOpenDir).toHaveBeenCalledWith('src')
    fireEvent.click(screen.getByRole('button', { name: /📄 README\.md/ }))
    expect(onOpenFile).toHaveBeenCalledWith('README.md')
  })

  it('renders git status and commits with trimmed message', () => {
    const onStage = vi.fn()
    const onCommit = vi.fn()
    const status: GitStatusView = {
      branch: 'main',
      clean: false,
      files: [{ index: '?', worktree: '?', path: 'new.txt' }],
    }
    render(<GitPanel status={status} onStage={onStage} onCommit={onCommit} />)
    expect(screen.getByText('main')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '暂存' }))
    expect(onStage).toHaveBeenCalledWith(['new.txt'])
    fireEvent.change(screen.getByLabelText('提交信息'), { target: { value: 'feat: test' } })
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    expect(onCommit).toHaveBeenCalledWith('feat: test')
  })

  it('lists sessions, marks active and calls select/create', () => {
    const onSelect = vi.fn()
    const onCreate = vi.fn()
    const sessions: SessionSummaryView[] = [
      {
        id: 's1',
        workspaceId: 'w1',
        agentId: 'acp',
        state: 'awaiting_permission',
        lastSeq: 5,
        title: 'Demo',
        createdAt: 1,
        updatedAt: 2,
      },
    ]
    render(
      <SessionList
        sessions={sessions}
        activeSessionId="s1"
        onSelect={onSelect}
        onCreate={onCreate}
      />,
    )
    expect(screen.getByText('等待你审批')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Demo/ }))
    expect(onSelect).toHaveBeenCalledWith('s1')
    fireEvent.click(screen.getByRole('button', { name: '新建会话' }))
    expect(onCreate).toHaveBeenCalled()
  })
})
