import { app } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { terminalTheme } from '@shared/themes'
import { loadState } from './store'
import { hookSettings, isClaudeCommand } from './mcp'

/*
  Claude Code paints its UI with its own truecolor values, so whatever palette a
  terminal has, Claude looks the same in it. Its "ANSI" themes instead draw with
  the terminal's sixteen colours, which is what lets a Dracula or Gruvbox
  terminal actually colour Claude's output.

  The theme is handed over with `--settings`, which layers over the user's own
  settings for this one session only; their global choice is never rewritten.
  Dark or light follows the palette the terminal will really use, so the text
  Claude picks stays readable against its background.

  The same file carries the hooks that report when a prompt starts and ends.
*/

function settingsFile(terminalId: string, settings: Record<string, unknown>): string {
  const dir = join(app.getPath('userData'), 'claude')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `session-${terminalId.replace(/[^\w-]/g, '_')}.json`)
  writeFileSync(file, JSON.stringify(settings), 'utf8')
  return file
}

/** Add this app's per-session settings to a Claude invocation; anything else is untouched. */
export function withClaudeTheme(command: string | null, terminalId: string): string | null {
  if (!command || !isClaudeCommand(command)) return command
  // The user passed their own settings; theirs win.
  if (/--settings\b/.test(command)) return command

  const state = loadState()
  const { settings } = state
  const session: Record<string, unknown> = {}
  if (settings.claudeUsesTerminalColors) {
    const term = state.terminals.find((t) => t.id === terminalId)
    const palette = terminalTheme(term?.themeId ?? null, settings.terminalTheme, settings.appTheme)
    session.theme = palette.dark ? 'dark-ansi' : 'light-ansi'
  }
  const hooks = hookSettings(terminalId)
  if (hooks) {
    session.hooks = hooks
    // Asking the developer something should not itself need their permission.
    session.permissions = {
      allow: ['ask_creative_questions', 'list_creative_decisions', 'record_creative_decision'].map(
        (tool) => `mcp__deeproject-tasks__${tool}`
      )
    }
  }
  if (Object.keys(session).length === 0) return command

  try {
    return `${command} --settings "${settingsFile(terminalId, session)}"`
  } catch (err) {
    console.error('[claude-theme] could not write settings', err)
    return command
  }
}
