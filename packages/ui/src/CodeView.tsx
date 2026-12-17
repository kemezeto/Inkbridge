import type { Extension, Range } from '@codemirror/state'
import type { Decoration } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'

type CodeMirrorModules = [typeof import('@codemirror/state'), typeof import('@codemirror/view')]

let modulesPromise: Promise<CodeMirrorModules> | null = null

function loadCodeMirror(): Promise<CodeMirrorModules> {
  modulesPromise ??= Promise.all([import('@codemirror/state'), import('@codemirror/view')])
  return modulesPromise
}

export interface CodeViewProps {
  value: string
  ariaLabel?: string
  /** Optional decoration class per line (e.g. add/del/hunk for diff views). */
  lineClasses?: ReadonlyArray<string | undefined>
  className?: string
}

/**
 * Read-only CodeMirror 6 code/diff viewer (ADR-0007), loaded lazily so CodeMirror stays out of
 * the initial Web shell bundle. Renders a plain <pre> fallback until the editor chunk loads
 * (also keeps lightweight DOM tests synchronous). Uses design-token theming and line
 * decorations for unified diff rendering; no editing surface is exposed.
 */
export function CodeView({ value, ariaLabel, lineClasses, className }: CodeViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let cancelled = false
    let view: { destroy(): void } | null = null
    const parent = hostRef.current
    if (!parent) return
    setLoaded(false)
    void loadCodeMirror()
      .then(([stateModule, viewModule]) => {
        if (cancelled || !hostRef.current) return
        const { EditorState } = stateModule
        const { Decoration: DecorationClass, EditorView, lineNumbers } = viewModule
        const lines = value.split('\n')
        const decorations: Range<Decoration>[] = []
        if (lineClasses && lineClasses.length > 0) {
          let offset = 0
          for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index] ?? ''
            const classNameForLine = lineClasses[index]
            if (classNameForLine) {
              decorations.push(DecorationClass.line({ class: classNameForLine }).range(offset))
            }
            offset += line.length + 1
          }
        }
        const theme = EditorView.theme({
          '&': {
            color: 'var(--ib-text)',
            backgroundColor: 'var(--ib-code-bg)',
            fontSize: 'var(--ib-text-xs)',
            maxHeight: '360px',
          },
          '&.cm-focused': { outline: 'none' },
          '.cm-scroller': { fontFamily: 'var(--ib-font-mono)', overflow: 'auto' },
          '.cm-gutters': {
            backgroundColor: 'var(--ib-code-bg)',
            color: 'var(--ib-text-muted)',
            border: 'none',
          },
          '.cm-content': { caretColor: 'transparent' },
          '.cm-line': { padding: '0 6px' },
          '.cm-diff-add': {
            backgroundColor: 'var(--ib-diff-add-bg)',
            color: 'var(--ib-diff-add-text)',
          },
          '.cm-diff-del': {
            backgroundColor: 'var(--ib-diff-del-bg)',
            color: 'var(--ib-diff-del-text)',
          },
          '.cm-diff-hunk': {
            backgroundColor: 'var(--ib-diff-hunk-bg)',
            color: 'var(--ib-info)',
          },
          '.cm-diff-meta': { color: 'var(--ib-text-muted)' },
        })
        const extensions: Extension[] = [
          lineNumbers(),
          EditorView.lineWrapping,
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          theme,
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel ?? '代码内容',
            tabindex: '0',
          }),
          ...(decorations.length > 0
            ? [EditorView.decorations.of(DecorationClass.set(decorations))]
            : []),
        ]
        const fallback = hostRef.current.querySelector('.ib-code-fallback')
        if (fallback instanceof HTMLElement) fallback.style.display = 'none'
        const editor = new EditorView({
          state: EditorState.create({ doc: value, extensions }),
          parent: hostRef.current,
        })
        view = editor
        if (!cancelled) setLoaded(true)
      })
      .catch(() => {
        // Keep the plain <pre> fallback if the CodeMirror chunk fails to load.
      })
    return () => {
      cancelled = true
      view?.destroy()
    }
  }, [value, ariaLabel, lineClasses])

  return (
    <div
      ref={hostRef}
      className={`ib-code-view${className ? ` ${className}` : ''}`}
      data-codemirror={loaded ? 'ready' : 'fallback'}
    >
      {loaded ? null : <pre className="ib-pre ib-code-fallback">{value}</pre>}
    </div>
  )
}
