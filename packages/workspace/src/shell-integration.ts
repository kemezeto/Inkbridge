export type ShellIntegrationEventType =
  'prompt_start' | 'command_start' | 'command_executed' | 'command_finished'

export interface ShellIntegrationEvent {
  type: ShellIntegrationEventType
  exitCode?: number
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: OSC 133 markers intentionally contain ESC/BEL
const OSC_133_RE = /\x1b\]133;([A-D])(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/g

/**
 * Incremental parser for OSC 133 shell-integration semantic markers:
 *   A = prompt start, B = command start, C = command executed, D;<exit> = command finished.
 * Handles markers split across chunk boundaries; non-marker text is ignored.
 */
export class ShellIntegrationParser {
  private buffer = ''
  private readonly listener: ((event: ShellIntegrationEvent) => void) | undefined

  constructor(listener?: (event: ShellIntegrationEvent) => void) {
    this.listener = listener
  }

  feed(chunk: string): ShellIntegrationEvent[] {
    this.buffer += chunk
    const events: ShellIntegrationEvent[] = []
    OSC_133_RE.lastIndex = 0
    let match: RegExpExecArray | null = OSC_133_RE.exec(this.buffer)
    let lastIndex = 0
    while (match !== null) {
      lastIndex = OSC_133_RE.lastIndex
      const code = match[1]
      const params = match[2]
      let event: ShellIntegrationEvent | undefined
      if (code === 'A') event = { type: 'prompt_start' }
      else if (code === 'B') event = { type: 'command_start' }
      else if (code === 'C') event = { type: 'command_executed' }
      else if (code === 'D') {
        const exitCode = params !== undefined ? Number.parseInt(params, 10) : Number.NaN
        event = {
          type: 'command_finished',
          ...(Number.isFinite(exitCode) ? { exitCode } : {}),
        }
      }
      if (event) {
        events.push(event)
        this.listener?.(event)
      }
      match = OSC_133_RE.exec(this.buffer)
    }
    // Keep any trailing partial escape sequence (e.g. a marker split across chunks).
    const tail = this.buffer.slice(lastIndex)
    const escIndex = tail.lastIndexOf('\x1b')
    if (escIndex >= 0 && tail.length - escIndex <= 64) {
      this.buffer = tail.slice(escIndex)
    } else {
      this.buffer = ''
    }
    return events
  }

  reset(): void {
    this.buffer = ''
  }
}

/** Convenience helper producing a bash/zsh prompt snippet with OSC 133 markers (basic). */
export function bashShellIntegrationSnippet(): string {
  return [
    'inkbridge_prompt_start() { printf "\\033]133;A\\007"; }',
    'inkbridge_command_start() { printf "\\033]133;B\\007"; }',
    'inkbridge_command_finished() { printf "\\033]133;D;%s\\007" "$1"; }',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansion in generated shell snippet
    'PROMPT_COMMAND="inkbridge_command_finished $?; inkbridge_prompt_start${PROMPT_COMMAND:+;$PROMPT_COMMAND}"',
    'PS1="\\[\\e]133;B\\a\\]$PS1"',
  ].join('\n')
}
