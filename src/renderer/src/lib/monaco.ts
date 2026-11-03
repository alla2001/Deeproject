// The full entry point, not `editor.api`: that one ships the bare editor core
// with no language contributions, so Lua/Luau and friends would have no syntax
// highlighting and `languages.typescript` would not exist.
import { appTheme, terminalTheme, type AppTheme, type TerminalTheme } from '@shared/themes'
import { useStore } from '../state'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'

/**
 * Monaco resolves its language services through this hook. Vite compiles each
 * `?worker` import into a same-origin bundle, which is why the renderer is
 * served over app:// rather than file:// — workers cannot start from an opaque
 * origin.
 */
self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new JsonWorker()
    if (label === 'typescript' || label === 'javascript') return new TsWorker()
    return new EditorWorker()
  }
}

let configured = false

const hex = (c: string): string => c.replace('#', '')

/**
 * Point the editor at the current themes. The background and chrome come from
 * the app theme so the editor sits flush with the panels around it; syntax
 * colours come from the terminal palette, which is where a theme's character is.
 */
export function applyEditorTheme(app: AppTheme, term: TerminalTheme): void {
  const c = app.colors
  const t = term.colors
  monaco.editor.defineTheme('deeproject', {
    base: app.dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: hex(c.textFaint), fontStyle: 'italic' },
      { token: 'keyword', foreground: hex(t.magenta) },
      { token: 'string', foreground: hex(t.green) },
      { token: 'number', foreground: hex(t.yellow) },
      { token: 'type', foreground: hex(t.cyan) },
      { token: 'function', foreground: hex(t.blue) }
    ],
    colors: {
      'editor.background': c.bg,
      'editor.foreground': c.text,
      'editorLineNumber.foreground': c.textFaint,
      'editorLineNumber.activeForeground': c.textDim,
      'editor.selectionBackground': t.selectionBackground,
      'editor.lineHighlightBackground': c.bg1,
      'editorCursor.foreground': c.accent,
      'editorIndentGuide.background1': c.lineSoft,
      'editorWidget.background': c.bg1,
      'editorWidget.border': c.line,
      'editorSuggestWidget.background': c.bg1,
      'input.background': c.bg2,
      'dropdown.background': c.bg2,
      'scrollbarSlider.background': c.line + '80'
    }
  })
  monaco.editor.setTheme('deeproject')
}

/** One-time setup; the theme itself is applied by `applyEditorTheme`. */
export function ensureTheme(): void {
  if (configured) return
  configured = true
  const { settings } = useStore.getState()
  applyEditorTheme(
    appTheme(settings.appTheme),
    terminalTheme(null, settings.terminalTheme, settings.appTheme)
  )

  // The app never type-checks the user's project, so silence the diagnostics
  // Monaco would otherwise report against files it cannot resolve.
  const ts = monaco.languages.typescript
  if (ts) {
    const options = { noSemanticValidation: true, noSyntaxValidation: false }
    ts.typescriptDefaults.setDiagnosticsOptions(options)
    ts.javascriptDefaults.setDiagnosticsOptions(options)
  }
}

export { monaco }
