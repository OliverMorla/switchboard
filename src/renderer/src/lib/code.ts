import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, LanguageDescription, StreamLanguage, syntaxHighlighting, type StreamParser } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { baseName, isEnvFile, type Eol } from '@shared/files'
import { findPanel } from './findPanel'

/**
 * The editor itself: CodeMirror 6, dressed in Switchboard's tokens (editor.css), so light and dark
 * switch without it knowing. Loaded only once the editor panel opens, and each language only for its files.
 */

const colour = (name: string): string => `var(--code-${name})`
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], color: colour('keyword') },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: colour('string') },
  { tag: [t.number, t.bool, t.null, t.atom, t.escape, t.special(t.variableName)], color: colour('value') },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: colour('name') },
  { tag: [t.typeName, t.className, t.namespace, t.attributeName], color: colour('type') },
  { tag: [t.tagName, t.heading], color: colour('tag') },
  { tag: t.heading, fontWeight: '600' },
  { tag: [t.comment, t.meta, t.processingInstruction], color: colour('quiet') },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: colour('mark') },
  { tag: [t.link, t.url], color: colour('name'), textDecoration: 'underline' },
  { tag: t.definition(t.propertyName), color: colour('text'), fontWeight: '500' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.invalid, color: colour('bad') }
])

/** KEY=value files: comments, quotes over several lines, ${OTHER} inside values. */
const envParser: StreamParser<{ at: 'key' | 'value' | 'rest'; quote: string }> = {
  name: 'env',
  startState: () => ({ at: 'key', quote: '' }),
  token(s, st) {
    if (s.sol() && !st.quote) st.at = 'key'
    if (st.quote) {
      if (st.quote !== "'" && s.match(/^\$(\{[^}\n]*\}|\w+)/)) return 'variableName.special'
      while (!s.eol()) {
        if (st.quote !== "'" && s.peek() === '$' && s.match(/^\$(\{[^}\n]*\}|\w+)/, false)) return 'string'
        const ch = s.next()
        if (ch === '\\' && st.quote !== "'") s.next()
        else if (ch === st.quote) {
          st.quote = ''
          break
        }
      }
      return 'string'
    }
    if (s.eatSpace()) return null
    if (st.at === 'key') {
      if (s.peek() === '#') return s.skipToEnd(), 'comment'
      if (s.match(/^export(?=\s)/)) return 'keyword'
      if (s.eat('=')) return (st.at = 'value'), 'operator'
      if (s.match(/^[\w.-]+/)) return 'propertyName.definition'
      return s.next(), null
    }
    if (s.peek() === '#' && /\s/.test(s.string[s.pos - 1] ?? '')) return s.skipToEnd(), 'comment'
    const q = s.peek()
    // Only a value's first character can open a quote: in `it's` it's just a character.
    if (st.at === 'value' && (q === '"' || q === "'" || q === '`')) {
      st.at = 'rest'
      s.next()
      st.quote = q
      return 'string'
    }
    st.at = 'rest'
    if (s.match(/^\$(\{[^}\n]*\}|\w+)/)) return 'variableName.special'
    s.next()
    s.eatWhile(/[^\s$#]/)
    return 'string'
  },
  languageData: { commentTokens: { line: '#' } }
}
const env = StreamLanguage.define(envParser)

/** What a file is written in, by its name. */
export const languageName = (path: string): string => (isEnvFile(path) ? 'Env' : (LanguageDescription.matchFilename(languages, baseName(path))?.name ?? 'Text'))

/** Tabs or spaces, and how many, from what the file does already. */
function indentOf(text: string): string {
  const m = /^(\t| {2,8})\S/m.exec(text.slice(0, 20_000))
  return !m ? '  ' : m[1] === '\t' ? '\t' : m[1]!.length >= 4 ? '    ' : '  '
}

const language = new Compartment()
const locked = new Compartment()

export const setReadOnly = (on: boolean) => locked.reconfigure(EditorState.readOnly.of(on))

/** The language, once it has loaded; null when the file has none. */
export async function languageFor(path: string): Promise<ReturnType<Compartment['reconfigure']> | null> {
  if (isEnvFile(path)) return null
  const d = LanguageDescription.matchFilename(languages, baseName(path))
  const l = d && (await d.load().catch(() => null))
  return l ? language.reconfigure(l) : null
}

// What's unusual and invisible, except the \r of a file with mixed line endings (the footer says so).
const ODD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff\ufff9-\ufffc]/g

const base: Extension = [
  lineNumbers(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
  highlightSpecialChars({ specialChars: ODD }),
  history(),
  drawSelection(),
  indentOnInput(),
  bracketMatching(),
  highlightSelectionMatches(),
  search({ top: true, literal: true, createPanel: findPanel }),
  syntaxHighlighting(highlight),
  EditorState.tabSize.of(4),
  EditorState.phrases.of({ go: 'Go', close: 'Close' }),
  keymap.of([...searchKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap])
]

export function newState(text: string, o: { path: string; eol: Eol; readOnly: boolean; changed: (state: EditorState) => void }): EditorState {
  const wraps = isEnvFile(o.path) || /\.(md|mdx|markdown|txt)$/i.test(o.path)
  return EditorState.create({
    doc: text,
    extensions: [
      // With mixed endings the \r stay in the text, so lines you don't touch keep theirs.
      o.eol === 'mixed' ? EditorState.lineSeparator.of('\n') : [],
      language.of(isEnvFile(o.path) ? env : []),
      locked.of(EditorState.readOnly.of(o.readOnly)),
      indentUnit.of(indentOf(text)),
      wraps ? EditorView.lineWrapping : [],
      EditorView.contentAttributes.of({ 'aria-label': `Contents of ${o.path}`, tabindex: '0' }),
      EditorView.updateListener.of((u) => u.docChanged && o.changed(u.state)),
      base
    ]
  })
}
