import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isClaudeCommand } from './mcp'

/*
  Standing instructions every Claude session started from this app works under.

  They travel as a plugin loaded for that one session (`--plugin-dir`), whose
  only content is a pair of hooks. That is deliberate:

  - `--append-system-prompt` does not reach a resumed chat. Claude records the
    system prompt on a conversation's first request and replays the record, so a
    chat begun before the policy existed would never see it.
  - SessionStart runs again on resume, /clear and after a compaction, which is
    exactly when the text would otherwise be missing. SubagentStart gives it to
    delegated work, which starts with none of the parent's context.
  - It leaves `--settings` and `--mcp-config` alone, so it still applies when a
    command brings its own.

  The text lives beside the app's other data and never in the repository: it is
  the studio's, not the program's.
*/

/** Claude replaces a longer hook string with a 2,000 character preview. */
const HOOK_TEXT_LIMIT = 9000

const EVENTS = ['SessionStart', 'SubagentStart'] as const

const INTRO =
  `The studio policy below was set by the developer in Deeproject. It applies to every Claude session and subagent in their projects.

In Deeproject, creative questions go through the ask_creative_questions tool (server deeproject-tasks): it shows the developer a form inside this session and returns the answers to this chat. Use it for the interview the policy describes, not AskUserQuestion or a list in a reply. The decision history is read with list_creative_decisions and added to with record_creative_decision; it is never kept in a file in the project, even where the project already has one. After a compaction, read it again before design work. A run without these tools puts its open questions in its output, and a subagent reports them to the lead agent.

`

function policyFile(): string {
  return join(app.getPath('userData'), 'studio-policy.md')
}

export function readPolicy(): string {
  const file = policyFile()
  return existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : ''
}

export function savePolicy(text: string): void {
  writeFileSync(policyFile(), text.replace(/\r\n/g, '\n'), 'utf8')
  // Refreshes the hooks too, so sessions already open pick it up at their next
  // resume, clear, compaction or subagent.
  preparePlugin()
}

/** Split at line breaks into pieces that each fit in one hook's output. */
function pieces(text: string): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > HOOK_TEXT_LIMIT) {
    const at = rest.lastIndexOf('\n', HOOK_TEXT_LIMIT)
    const cut = at > 0 ? at : HOOK_TEXT_LIMIT
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  out.push(rest)
  return out
}

/** JSON in plain ASCII, so no console code page can garble it on the way. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  )
}

/** Write the session plugin for the current text. Null when there is no policy. */
function preparePlugin(): string | null {
  const root = join(app.getPath('userData'), 'studio-policy')
  const text = readPolicy().trim()
  const hooksFile = join(root, 'hooks', 'hooks.json')
  if (!text) {
    rmSync(hooksFile, { force: true })
    return null
  }

  mkdirSync(join(root, '.claude-plugin'), { recursive: true })
  mkdirSync(join(root, 'hooks'), { recursive: true })
  writeFileSync(
    join(root, '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'studio-policy',
      version: '1.0.0',
      description: 'The studio policy set in Deeproject.'
    }),
    'utf8'
  )

  const cmd = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
  const parts = pieces(INTRO + text)
  const hooks: Record<string, unknown> = {}
  for (const event of EVENTS) {
    hooks[event] = [
      {
        hooks: parts.map((part, i) => {
          const file = join(root, `${event}-${i + 1}.json`)
          writeFileSync(
            file,
            asciiJson({ hookSpecificOutput: { hookEventName: event, additionalContext: part } }),
            'utf8'
          )
          return { type: 'command', command: cmd, args: ['/d', '/c', 'type', file] }
        })
      }
    ]
  }
  writeFileSync(hooksFile, JSON.stringify({ hooks }), 'utf8')
  return root
}

/** The plugin folder to hand to Claude, or null when there is no policy. */
export function policyPlugin(): string | null {
  try {
    return preparePlugin()
  } catch (err) {
    console.error('[studio-policy] could not prepare the policy', err)
    return null
  }
}

/** Put the policy on a Claude invocation; any other command is untouched. */
export function withStudioPolicy(command: string, plugin = policyPlugin()): string {
  if (!plugin || !isClaudeCommand(command)) return command
  // Straight after the program name, so it holds for subcommands as well.
  return command.replace(/^\s*\S+/, (claude) => `${claude} --plugin-dir "${plugin}"`)
}
