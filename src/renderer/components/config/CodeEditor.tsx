import { useEffect, useImperativeHandle, useRef } from 'react'
import type { Ref } from 'react'
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, undo } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, bracketMatching, indentUnit, syntaxHighlighting } from '@codemirror/language'
import type { StreamParser } from '@codemirror/language'
import { json } from '@codemirror/legacy-modes/mode/javascript'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { yaml } from '@codemirror/legacy-modes/mode/yaml'
import { lintGutter, setDiagnostics } from '@codemirror/lint'
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { EditorState, RangeSetBuilder } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import type { ConfigFormat } from '@shared/configs'
import { valuePlaces } from '@shared/configText'
import type { ConfigProblem } from '@shared/configText'
import { t } from '../../i18n/t'

const hocon: StreamParser<{ long: boolean }> = {
  startState: () => ({ long: false }),
  token(stream, state) {
    if (state.long || stream.match('"""')) {
      state.long = !stream.match(/^.*?"""/)
      if (state.long) stream.skipToEnd()
      return 'string'
    }
    if (stream.eatSpace()) return null
    if (stream.match(/^(?:#|\/\/).*/)) return 'comment'
    if (stream.match(/^"(?:\\.|[^"\\])*"?(?=\s*(?:[:={]|\+=))/) || stream.match(/^[\w.-]+(?=\s*(?:[:={]|\+=))/)) return 'atom'
    if (stream.match(/^"(?:\\.|[^"\\])*"?/)) return 'string'
    if (stream.match(/^\$\{[^}]*\}?/)) return 'variableName'
    if (stream.match(/^-?\d+(?:\.\d+)?\b/)) return 'number'
    if (stream.match(/^(?:true|false|null|include)\b/)) return 'keyword'
    if (!stream.match(/^[\w.-]+/)) stream.next()
    return null
  },
}
const LANGUAGE: Record<ConfigFormat, StreamParser<unknown>> = {
  yaml, toml, properties, json, json5: json, hocon: hocon as StreamParser<unknown>,
}

const colors = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--color-muted)', fontStyle: 'italic' },
  { tag: [tags.string, tags.special(tags.string), tags.quote], color: 'var(--color-code-text)' },
  { tag: [tags.number, tags.bool], color: 'var(--color-accent-2)' },
  { tag: [tags.atom, tags.propertyName, tags.definition(tags.variableName), tags.heading], color: 'var(--color-accent-3)' },
  { tag: [tags.keyword, tags.meta], color: 'var(--color-accent-2)' },
])
const look = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--color-code-bg)', color: 'var(--color-text)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
  '.cm-content': { caretColor: 'var(--color-text)' },
  '.cm-cursor': { borderLeftColor: 'var(--color-text)' },
  '.cm-gutters': { backgroundColor: 'var(--color-code-bg)', color: 'var(--color-muted)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#ffffff0a' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#4b6a8a80' },
  '.cm-secret': { WebkitTextSecurity: 'disc' },
}, { dark: true })

/** The words of the search panel. */
const phrases = EditorState.phrases.of({
  Find: 'Найти', Replace: 'Заменить на', next: 'Дальше', previous: 'Назад', all: 'Все',
  replace: 'Заменить', 'replace all': 'Заменить все', close: 'Закрыть', 'current match': 'найдено', 'on line': 'в строке', 'replaced $ matches': 'Заменено: $', 'replaced match on line $': 'Заменено в строке $',
  'Selection deleted': 'Выделенное удалено', Diagnostics: 'Ошибки', 'No diagnostics': 'Ошибок нет',
})

function secrets(format: ConfigFormat, keys: readonly string[]) {
  const mark = Decoration.mark({ class: 'cm-secret' })
  const build = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>()
    for (const { start, end } of valuePlaces(format, view.state.doc.toString(), keys).sort((a, b) => a.start - b.start)) builder.add(start, end, mark)
    return builder.finish()
  }
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet
    constructor(view: EditorView) { this.decorations = build(view) }
    update(update: ViewUpdate) { if (update.docChanged) this.decorations = build(update.view) }
  }, { decorations: (plugin) => plugin.decorations })
}

export interface CodeEditorHandle {
  undo(): void
  redo(): void
  search(): void
  /** The cursor on this line, in the middle of the screen. */
  show(line: number): void
}

export default function CodeEditor({ ref, label, format, value, secretKeys, problem, onChange, onSave }: {
  ref?: Ref<CodeEditorHandle>
  label: string
  format: ConfigFormat
  value: string
  /** The values of these keys are covered with dots. */
  secretKeys: readonly string[]
  problem: ConfigProblem | null
  onChange(text: string): void
  onSave(): void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const latest = useRef({ onChange, onSave })
  useEffect(() => { latest.current = { onChange, onSave } })
  const initial = useRef(value)
  const keys = secretKeys.join('\n')

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial.current,
        extensions: [
          phrases, EditorView.lineWrapping, lineNumbers(), lintGutter(), highlightActiveLineGutter(), history(), drawSelection(), highlightActiveLine(), bracketMatching(), highlightSelectionMatches(), search({ top: true }),
          indentUnit.of('  '), StreamLanguage.define(LANGUAGE[format]), syntaxHighlighting(colors), look, EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
          keys ? secrets(format, keys.split('\n')) : [],
          keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { latest.current.onSave(); return true } }, ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return
            initial.current = update.state.doc.toString()
            latest.current.onChange(initial.current)
          }),
        ],
      }),
    })
    view.current = editor
    return () => {
      view.current = null
      editor.destroy()
    }
  }, [format, keys, label])

  // Another text from outside is one more change: it can be undone, and apart from the typing before it.
  useEffect(() => {
    const editor = view.current
    if (editor && value !== initial.current) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value }, annotations: isolateHistory.of('full') })
  }, [value])

  useEffect(() => {
    const editor = view.current
    if (!editor) return
    const line = problem && editor.state.doc.line(Math.min(Math.max(problem.line, 1), editor.state.doc.lines))
    editor.dispatch(setDiagnostics(editor.state, line ? [{ from: line.from, to: line.to, severity: 'error', message: t('configs.mistake', { line: problem.line }) }] : []))
  }, [problem])

  useImperativeHandle(ref, () => {
    const run = (action: (editor: EditorView) => void) => () => {
      const editor = view.current
      if (!editor) return
      editor.focus()
      action(editor)
    }
    return {
      undo: run((editor) => undo(editor)),
      redo: run((editor) => redo(editor)),
      search: run((editor) => openSearchPanel(editor)),
      show: (number) => run((editor) => {
        const line = editor.state.doc.line(Math.min(Math.max(number, 1), editor.state.doc.lines))
        editor.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
      })(),
    }
  }, [])

  return <div ref={host} className="config-code" />
}
