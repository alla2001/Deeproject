import type { TeamChatEntry } from '@shared/types'

/** Works with Claude Code's transcript files: one JSON object per line. */

interface Line {
  type?: string
  uuid?: string
  parentUuid?: string | null
  isMeta?: boolean
  isSidechain?: boolean
  timestamp?: string
  cwd?: string
  sessionId?: string
  summary?: string
  customTitle?: string
  aiTitle?: string
  message?: { role?: string; content?: unknown }
}

interface Block {
  type?: string
  text?: string
  name?: string
  input?: Record<string, unknown>
}

function parse(line: string): Line | null {
  try {
    return JSON.parse(line) as Line
  } catch {
    return null
  }
}

/** What a person typed, or null for the many "user" lines nobody did. */
function promptOf(line: Line): string | null {
  if (line.type !== 'user' || line.isMeta || line.isSidechain) return null
  const content = line.message?.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content) && !(content as Block[]).some((b) => b.type === 'tool_result')
        ? (content as Block[]).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
        : ''
  const clean = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  // Slash commands and their output are recorded as tagged user messages.
  if (!clean || /^<(command-|local-command|bash-|task-notification)/.test(clean)) return null
  return clean
}

export interface TranscriptFacts {
  title: string | null
  firstPrompt: string | null
  lastPrompt: string | null
}

export function readFacts(text: string, into: TranscriptFacts): void {
  for (const raw of text.split('\n')) {
    // Most lines are tool output; skip parsing the ones that cannot matter.
    if (!/"type":"(user|summary|custom-title|ai-title)"/.test(raw)) continue
    const line = parse(raw)
    if (!line) continue
    const title = line.customTitle ?? line.aiTitle ?? (line.type === 'summary' ? line.summary : null)
    if (title) into.title = title
    const prompt = promptOf(line)
    if (prompt) {
      into.firstPrompt ??= prompt.slice(0, 200)
      into.lastPrompt = prompt.slice(0, 2000)
    }
  }
}

/** The arguments worth a glance: what was run, or which file. */
function toolLine(block: Block): string {
  const input = block.input ?? {}
  const hint = input.command ?? input.file_path ?? input.pattern ?? input.description ?? input.url ?? ''
  return `${block.name ?? 'tool'}${hint ? `: ${String(hint).split('\n')[0].slice(0, 200)}` : ''}`
}

export function toEntries(text: string): TeamChatEntry[] {
  const entries: TeamChatEntry[] = []
  for (const raw of text.split('\n')) {
    const line = raw ? parse(raw) : null
    if (!line || line.isSidechain) continue
    const at = line.timestamp ? Date.parse(line.timestamp) || null : null
    const prompt = promptOf(line)
    if (prompt) entries.push({ role: 'user', text: prompt, at })
    if (line.type !== 'assistant' || !Array.isArray(line.message?.content)) continue
    for (const block of line.message.content as Block[]) {
      if (block.type === 'text' && block.text?.trim()) entries.push({ role: 'assistant', text: block.text.trim(), at })
      else if (block.type === 'tool_use') entries.push({ role: 'tool', text: toolLine(block), at })
    }
  }
  return entries
}

/*
  Common credential shapes. Teammates are trusted with the chat, but a token
  that scrolled past in one is not something its owner meant to hand over. None
  of these can contain a quote or backslash, so a line stays valid JSON.
*/
const SECRETS = [
  /sk-ant-[\w-]{20,}/g,
  /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /github_pat_\w{40,}/g,
  /ntn_[A-Za-z0-9]{30,}/g,
  /r8_[A-Za-z0-9]{30,}/g,
  /xox[abprs]-[\w-]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /AIza[\w-]{35}/g,
  /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/g,
  /_\|WARNING:-DO-NOT-SHARE-THIS[^"\\\s]*/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|[A-Za-z0-9+/=\s])+-----END [A-Z ]*PRIVATE KEY-----/g,
  /dpteam1\.[\w-]{40,}/g
]

export function redact(text: string): string {
  return SECRETS.reduce((out, pattern) => out.replace(pattern, '[redacted]'), text)
}

/**
 * Make a teammate's transcript resumable here: point it at this machine's
 * folder, and drop thinking blocks, whose signatures belong to the account that
 * produced them. A line left with nothing is removed and its reply re-parented.
 */
export function localise(text: string, projectPath: string, sessionId: string): string {
  const moved = new Map<string, string | null>()
  const out: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw ? parse(raw) : null
    if (!line) continue
    if (typeof line.cwd === 'string') line.cwd = projectPath
    if (typeof line.sessionId === 'string') line.sessionId = sessionId
    if (line.parentUuid && moved.has(line.parentUuid)) line.parentUuid = moved.get(line.parentUuid)!
    if (line.type === 'assistant' && Array.isArray(line.message?.content)) {
      const kept = (line.message.content as Block[]).filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking')
      if (kept.length === 0) {
        if (line.uuid) moved.set(line.uuid, line.parentUuid ?? null)
        continue
      }
      line.message.content = kept
    }
    out.push(JSON.stringify(line))
  }
  return `${out.join('\n')}\n`
}
