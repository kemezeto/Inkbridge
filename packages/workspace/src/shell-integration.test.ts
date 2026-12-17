import { describe, expect, it } from 'vitest'
import { bashShellIntegrationSnippet, ShellIntegrationParser } from './shell-integration'

describe('ShellIntegrationParser', () => {
  it('parses OSC 133 A/B/C/D markers including exit codes and chunk boundaries', () => {
    const seen: string[] = []
    const parser = new ShellIntegrationParser((event) => {
      seen.push(`${event.type}${event.exitCode !== undefined ? `:${event.exitCode}` : ''}`)
    })
    const events = parser.feed('hello output \x1b]133;A\x07$ ')
    expect(events.map((e) => e.type)).toEqual(['prompt_start'])
    // marker split across chunks
    expect(parser.feed('\x1b]133;').map((e) => e.type)).toEqual([])
    expect(parser.feed('B\x07ls\r\n').map((e) => e.type)).toEqual(['command_start'])
    const rest = parser.feed('out\x1b]133;C\x07more\x1b]133;D;7\x07')
    expect(rest).toEqual([{ type: 'command_executed' }, { type: 'command_finished', exitCode: 7 }])
    expect(seen).toEqual([
      'prompt_start',
      'command_start',
      'command_executed',
      'command_finished:7',
    ])
  })

  it('ignores non-marker output and supports BEL/ST terminators and reset', () => {
    const parser = new ShellIntegrationParser()
    expect(parser.feed('plain text without markers')).toEqual([])
    expect(parser.feed('\x1b]133;A\x1b\\')).toEqual([{ type: 'prompt_start' }])
    expect(parser.feed('\x1b]133;D;0\x07')).toEqual([{ type: 'command_finished', exitCode: 0 }])
    parser.reset()
    expect(parser.feed('\x1b]133;D;3\x07')).toEqual([{ type: 'command_finished', exitCode: 3 }])
  })

  it('provides a bash snippet containing OSC 133 markers', () => {
    const snippet = bashShellIntegrationSnippet()
    expect(snippet).toContain('133;A')
    expect(snippet).toContain('133;D')
  })
})
