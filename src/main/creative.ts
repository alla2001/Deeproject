import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import type { CreativeAnswer, CreativeDelivery, CreativeItem } from '@shared/types'

/*
  Creative questions a Claude session has for the developer, and the decisions
  that came out of them.

  A question is asked with a tool call that returns at once. The developer
  answers in the project's session whenever they like, and the answer finds its
  own way back to the chat that asked:

  - Claude is working: its Stop hook hands the answers over, so it carries on
    with them instead of finishing.
  - Claude is waiting: a short line is typed for the developer, and the prompt
    hook attaches the answers to it.
  - Neither is known, or a half-written prompt is sitting there: they go along
    with whatever the developer sends next.

  Nothing is written into the project's own folder.
*/

/** Claude replaces longer hook text with a short preview. */
const HOOK_TEXT_LIMIT = 9000
const NUDGE = 'I answered your questions in Deeproject.'

type Phase = 'working' | 'waiting'

interface HookEvent {
  hook_event_name?: string
  session_id?: string
}

interface Terminals {
  write: (terminalId: string, data: string) => void
  projectOf: (terminalId: string) => string | null
}

const text = (value: unknown, limit = 4000): string =>
  typeof value === 'string' ? value.trim().slice(0, limit) : ''

class Creative extends EventEmitter {
  private items = new Map<string, CreativeItem[]>()
  private phases = new Map<string, Phase>()
  /** Terminals with something typed at the prompt and not sent. */
  private drafting = new Set<string>()
  /** Chats already told that this project has decisions on record. */
  private briefed = new Set<string>()
  private terminals: Terminals | null = null

  start(terminals: Terminals): void {
    this.terminals = terminals
  }

  // ---- storage ----------------------------------------------------------------

  private dir(): string {
    return join(app.getPath('userData'), 'creative')
  }

  private file(projectId: string): string {
    if (!/^[\w-]+$/.test(projectId)) throw new Error('Unusable project id.')
    return join(this.dir(), `${projectId}.json`)
  }

  list(projectId: string): CreativeItem[] {
    const known = this.items.get(projectId)
    if (known) return known
    const file = this.file(projectId)
    const items = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as { items: CreativeItem[] }).items
      : []
    this.items.set(projectId, items)
    return items
  }

  /** Read everything from disk again, after an import has added to it. */
  reload(): void {
    this.items.clear()
    for (const [projectId, items] of Object.entries(this.all())) this.emit('change', { projectId, items })
  }

  /** Every project with anything on record. */
  all(): Record<string, CreativeItem[]> {
    if (!existsSync(this.dir())) return {}
    const out: Record<string, CreativeItem[]> = {}
    for (const name of readdirSync(this.dir())) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      try {
        out[id] = this.list(id)
      } catch (err) {
        console.error(`[creative] could not read ${name}`, err)
      }
    }
    return out
  }

  private save(projectId: string, items: CreativeItem[]): void {
    const file = this.file(projectId)
    mkdirSync(this.dir(), { recursive: true })
    // Written beside and swapped in, so a crash cannot leave half a history.
    writeFileSync(`${file}.tmp`, JSON.stringify({ items }, null, 2), 'utf8')
    renameSync(`${file}.tmp`, file)
    this.items.set(projectId, items)
    this.emit('change', { projectId, items })
  }

  // ---- what Claude can do -----------------------------------------------------

  ask(projectId: string, terminalId: string | null, raw: unknown): CreativeItem[] {
    if (!Array.isArray(raw) || raw.length === 0) throw new Error('Pass at least one question.')
    const items = [...this.list(projectId)]
    const asked = raw.map((q: Record<string, unknown>): CreativeItem => {
      const title = text(q?.title, 120)
      const question = text(q?.question)
      if (!title || !question) throw new Error('Every question needs a title and a question.')
      return {
        id: randomUUID().slice(0, 8),
        status: 'open',
        terminalId,
        askedAt: Date.now(),
        title,
        question,
        why: text(q.why),
        evidence: text(q.evidence),
        blocks: text(q.blocks),
        images: (Array.isArray(q.images) ? q.images : [])
          .filter((p): p is string => typeof p === 'string' && isAbsolute(p) && existsSync(p))
          .slice(0, 6),
        ideas: (Array.isArray(q.ideas) ? q.ideas : []).map((i) => text(i, 1000)).filter(Boolean).slice(0, 6),
        recommendation: text(q.recommendation)
      }
    })
    for (const item of asked) {
      // Asking again about something still open replaces the first wording.
      const at = items.findIndex((i) => i.status === 'open' && i.title.toLowerCase() === item.title.toLowerCase())
      if (at < 0) items.push(item)
      else items[at] = { ...item, id: items[at].id }
    }
    this.save(projectId, items)
    return asked
  }

  /** Record a decision made in conversation, or add to one already on record. */
  record(projectId: string, raw: Record<string, unknown>): CreativeItem {
    const items = [...this.list(projectId)]
    const id = text(raw.id, 40)
    const at = id ? items.findIndex((i) => i.id === id) : -1
    if (id && at < 0) throw new Error(`No decision has the id ${id}. Call list_creative_decisions.`)
    const before = at < 0 ? null : items[at]
    const decision = text(raw.decision) || before?.answer || ''
    const title = text(raw.title, 120) || before?.title || ''
    if (!title || !decision) throw new Error('A decision needs a title and the decision itself.')

    const changed = before?.answer && before.answer !== decision
    const item: CreativeItem = {
      ...(before ?? { id: randomUUID().slice(0, 8), terminalId: null, askedAt: Date.now(), question: '' }),
      status: 'decided',
      title,
      answer: decision,
      answeredAt: before?.answeredAt && !changed ? before.answeredAt : Date.now(),
      deliveredAt: before?.deliveredAt ?? Date.now()
    }
    if (changed) {
      item.earlier = [
        ...(before.earlier ?? []),
        { answer: before.answer!, until: Date.now(), whyChanged: text(raw.why_changed) }
      ]
    }
    for (const key of ['reasoning', 'player_experience', 'alternatives', 'expected', 'result'] as const) {
      const value = text(raw[key])
      if (value) item[key] = value
    }
    if (at < 0) items.push(item)
    else items[at] = item
    this.save(projectId, items)
    return item
  }

  // ---- what the developer can do ----------------------------------------------

  answer(projectId: string, from: string, answers: CreativeAnswer[]): CreativeDelivery {
    const given = new Map(answers.map((a) => [a.id, a.answer?.trim() || null]))
    let target = from
    const items = this.list(projectId).map((item): CreativeItem => {
      if (item.status !== 'open' || !given.has(item.id)) return item
      const answer = given.get(item.id) ?? null
      // The chat that asked, when it is still going; otherwise the one in front.
      const terminalId = item.terminalId && this.phases.has(item.terminalId) ? item.terminalId : from
      target = terminalId
      return {
        ...item,
        terminalId,
        status: answer ? 'decided' : 'skipped',
        answer: answer ?? undefined,
        answeredAt: Date.now(),
        deliveredAt: undefined
      }
    })
    this.save(projectId, items)

    const targets = new Set(items.filter((i) => i.status !== 'open' && !i.deliveredAt).map((i) => i.terminalId))
    for (const id of targets) if (id) this.nudge(id)
    if (this.drafting.has(target)) return 'next-message'
    const phase = this.phases.get(target)
    return phase === 'waiting' ? 'now' : phase === 'working' ? 'when-done' : 'next-message'
  }

  private nudge(terminalId: string): void {
    if (this.phases.get(terminalId) !== 'waiting' || this.drafting.has(terminalId)) return
    this.terminals?.write(terminalId, `${NUDGE}\r`)
  }

  // ---- the session's side -----------------------------------------------------

  /** What was typed into a terminal, to know whether a prompt is half written. */
  onInput(terminalId: string, data: string): void {
    if (data.includes('\r') || data.includes('\x03')) this.drafting.delete(terminalId)
    // Arrow keys, focus reports and mouse moves are escape sequences; a paste
    // is one too, but it carries text.
    else if (!data.startsWith('\x1b') || data.startsWith('\x1b[200~')) this.drafting.add(terminalId)
  }

  onClosed(terminalId: string): void {
    this.phases.delete(terminalId)
    this.drafting.delete(terminalId)
  }

  /** Follow a session through its hooks. The return value is the hook's answer. */
  onHook(terminalId: string, event: HookEvent): Record<string, unknown> | null {
    const projectId = this.terminals?.projectOf(terminalId)
    switch (event.hook_event_name) {
      case 'UserPromptSubmit': {
        this.phases.set(terminalId, 'working')
        this.drafting.delete(terminalId)
        if (!projectId) return null
        const context = [this.brief(projectId, event.session_id), this.collect(projectId, terminalId)]
          .filter(Boolean)
          .join('\n\n')
        return context
          ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }
          : null
      }
      case 'Stop': {
        const answers = projectId ? this.collect(projectId, terminalId) : ''
        // Context rather than a "block", which the chat shows as a problem.
        if (answers) return { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: answers } }
        this.phases.set(terminalId, 'waiting')
        return null
      }
      case 'StopFailure':
      case 'Interrupt':
        this.phases.set(terminalId, 'waiting')
        return null
      case 'SessionEnd':
        this.onClosed(terminalId)
        return null
      default:
        return null
    }
  }

  /** Once per chat: that there is a history, and what is in it. */
  private brief(projectId: string, sessionId: string | undefined): string {
    if (!sessionId || this.briefed.has(sessionId)) return ''
    this.briefed.add(sessionId)
    const items = this.list(projectId)
    const decided = items.filter((i) => i.status === 'decided')
    const open = items.filter((i) => i.status === 'open')
    if (decided.length + open.length === 0) return ''
    const names = (list: CreativeItem[]): string => list.slice(-25).map((i) => i.title).join('; ')
    return [
      "This project's creative decision history is kept in Deeproject; list_creative_decisions returns it in full.",
      decided.length > 0 && `Decided (${decided.length}): ${names(decided)}.`,
      open.length > 0 && `Asked and waiting for the developer (${open.length}): ${names(open)}.`
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 3000)
  }

  /** The undelivered answers for one terminal, as many as fit; marks them delivered. */
  private collect(projectId: string, terminalId: string): string {
    const items = this.list(projectId)
    const taken = new Set<string>()
    let out = 'The developer answered these creative questions in Deeproject. They are recorded already.'
    for (const item of items) {
      if (item.status === 'open' || item.deliveredAt || item.terminalId !== terminalId) continue
      const entry =
        `\n\n[${item.id}] ${item.title}\nQuestion: ${item.question.slice(0, 600)}\n` +
        (item.status === 'skipped' ? 'The developer skipped this one; do not ask it again unasked.' : `Answer: ${item.answer}`)
      if (taken.size > 0 && out.length + entry.length > HOOK_TEXT_LIMIT - 3000) break
      out += entry
      taken.add(item.id)
    }
    if (taken.size === 0) return ''
    this.save(projectId, items.map((i) => (taken.has(i.id) ? { ...i, deliveredAt: Date.now() } : i)))
    return out
  }
}

export const creative = new Creative()

/** The history as Claude reads it. */
export function describeDecisions(items: CreativeItem[]): string {
  if (items.length === 0) return 'Nothing is recorded for this project yet.'
  const day = (at?: number): string => (at ? new Date(at).toISOString().slice(0, 10) : 'undated')
  return JSON.stringify(
    items.map((i) => ({
      id: i.id,
      status: i.status,
      date: day(i.answeredAt ?? i.askedAt),
      title: i.title,
      question: i.question || undefined,
      decision: i.answer,
      reasoning: i.reasoning,
      player_experience: i.player_experience,
      alternatives: i.alternatives ?? (i.ideas?.length ? i.ideas.join(' | ') : undefined),
      expected: i.expected,
      result: i.result,
      earlier: i.earlier?.map((e) => ({ decision: e.answer, until: day(e.until), why_changed: e.whyChanged }))
    })),
    null,
    1
  )
}
