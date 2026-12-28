import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { userInfo } from 'node:os'
import WebSocket from 'ws'
import type {
  Project,
  TeamChat,
  TeamChatEntry,
  TeamMember,
  TeamProject,
  TeamSession,
  TeamState,
  TeamStatus
} from '@shared/types'
import { sameProject } from '@shared/teamMatch'
import { attentionWatcher } from '../attention'
import { claudeHooks, isClaudeCommand } from '../mcp'
import { ptyManager } from '../pty'
import { rojoWatch } from '../rojoWatch'
import { SecretFile } from '../secrets'
import { loadState } from '../store'
import { ChatSync, download, placeTranscript, readMeta, relayFetch, type RelayDoc } from './chats'
import { makeInvite, open, openInvite, seal, type TeamKeys } from './crypto'
import { forgetRemotes, projectKeys } from './identity'
import { redact, toEntries } from './transcript'

/*
  The team: who has which project open, what their Claude is doing, whether
  their Rojo is holding the place, and the chats they have shared.

  Only projects marked as shared are ever mentioned to anyone.
*/

interface Membership {
  invite: string
  member: string
}

interface Presence {
  name: string
  allowRojoStop: boolean
  projects: TeamProject[]
}

type Direct =
  | { kind: 'rojo-stop'; ref: string; at: number; keys: string[] }
  | { kind: 'rojo-stopped'; ref: string; at: number; ok: boolean; error?: string }

interface HookEvent {
  hook_event_name?: string
  session_id?: string
  prompt?: string
}

type Result = { ok: boolean; error?: string }

const MAX_RETRY_MS = 30_000
const REPLY_MS = 15_000
/** Generous, because two PCs' clocks can disagree by minutes. */
const MAX_MESSAGE_AGE = 10 * 60_000

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

class TeamService extends EventEmitter {
  private readonly saved = new SecretFile<Membership>('team.bin')
  private readonly chatSync = new ChatSync()
  private keys: TeamKeys | null = null
  private me = ''
  private socket: WebSocket | null = null
  private status: TeamStatus = 'off'
  private error: string | null = null
  private retry: NodeJS.Timeout | null = null
  private retryMs = 1000
  private members = new Map<string, TeamMember>()
  private chats = new Map<string, TeamChat>()
  private sessions = new Map<string, TeamSession>()
  private lastPresence = ''
  private touched = false
  private syncing = false
  private syncAgain = false
  private pending = new Map<string, { to: string; done: (r: Result) => void }>()
  private handled = new Set<string>()
  private busy = new Set<string>()

  start(): void {
    claudeHooks.on('event', (terminalId: string, event: HookEvent) => this.onHook(terminalId, event))
    ptyManager.on('status', (e: { terminalId: string; status: string }) => {
      if (e.status === 'running') return this.touch()
      this.sessions.delete(e.terminalId)
      this.touch()
      this.sync()
    })
    attentionWatcher.on('update', () => this.onActivity())
    rojoWatch.on('change', () => this.touch())
    const membership = this.saved.get()
    if (membership) this.adopt(membership)
  }

  stop(): void {
    this.disconnect()
    rojoWatch.stop()
  }

  // ---- membership -------------------------------------------------------------

  async create(url: string, createKey: string): Promise<Result> {
    try {
      const keys = openInvite(makeInvite(url))
      const response = await fetch(`${keys.url}/v1/teams`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Create-Key': createKey.trim() },
        body: JSON.stringify({ team: keys.team, auth: keys.auth }),
        signal: AbortSignal.timeout(15_000)
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string }
        return { ok: false, error: body.error ?? `That address answered ${response.status}; is the relay running there?` }
      }
      this.enter(keys.invite)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: `Could not reach the relay. ${messageOf(err)}` }
    }
  }

  async join(invite: string): Promise<Result> {
    try {
      const keys = openInvite(invite)
      await relayFetch(keys, '/docs')
      this.enter(keys.invite)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: messageOf(err) }
    }
  }

  private enter(invite: string): void {
    this.disconnect()
    this.chatSync.reset()
    const membership = { invite, member: randomBytes(16).toString('hex') }
    this.saved.set(membership)
    this.adopt(membership)
  }

  private adopt(membership: Membership): void {
    try {
      this.keys = openInvite(membership.invite)
    } catch (err) {
      this.error = messageOf(err)
      return this.publish()
    }
    this.me = membership.member
    this.members.clear()
    this.chats.clear()
    this.connect()
  }

  /** Leaving takes your chats back with you. */
  async leave(): Promise<Result> {
    if (this.keys) {
      try {
        await this.chatSync.run(this.keys, this.who(), [])
      } catch (err) {
        return { ok: false, error: `Your shared chats could not be removed from the relay, so you are still in the team. ${messageOf(err)}` }
      }
    }
    this.disconnect()
    this.saved.set(null)
    this.chatSync.reset()
    this.keys = null
    this.members.clear()
    this.chats.clear()
    this.error = null
    this.setStatus('off')
    return { ok: true }
  }

  invite(): string | null {
    return this.keys?.invite ?? null
  }

  private who(): { id: string; name: string } {
    return { id: this.me, name: loadState().settings.teamName.trim() || userInfo().username }
  }

  // ---- connection -------------------------------------------------------------

  private connect(): void {
    const keys = this.keys
    if (!keys) return
    this.setStatus('connecting')
    const url = `${keys.url.replace(/^http/, 'ws')}/v1/teams/${keys.team}/socket?member=${this.me}`
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${keys.auth}` }, handshakeTimeout: 15_000 })
    this.socket = socket
    // The relay pings every 25 s; silence for longer means the line is dead.
    let alive: NodeJS.Timeout | null = null
    const heard = (): void => {
      if (alive) clearTimeout(alive)
      alive = setTimeout(() => socket.terminate(), 70_000)
    }
    socket.on('open', () => {
      heard()
      this.retryMs = 1000
      this.error = null
      this.lastPresence = ''
      forgetRemotes()
      this.setStatus('online')
      this.touch()
      void this.loadChats()
      this.sync()
    })
    socket.on('ping', heard)
    socket.on('message', (raw) => {
      heard()
      this.onMessage(raw.toString())
    })
    socket.on('unexpected-response', (_req, response) => {
      this.error =
        response.statusCode === 404 ? 'The relay does not know this team.' : `The relay answered ${response.statusCode}.`
      socket.terminate()
    })
    socket.on('error', (err) => (this.error ??= messageOf(err)))
    socket.on('close', () => {
      if (alive) clearTimeout(alive)
      if (this.socket !== socket) return
      this.socket = null
      for (const member of this.members.values()) this.markOffline(member)
      for (const wait of [...this.pending.values()]) wait.done({ ok: false, error: 'The connection dropped.' })
      this.setStatus('offline')
      this.retry = setTimeout(() => this.connect(), this.retryMs * (0.75 + Math.random() / 2))
      this.retryMs = Math.min(MAX_RETRY_MS, this.retryMs * 2)
    })
  }

  private disconnect(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    const socket = this.socket
    this.socket = null
    socket?.close()
  }

  private setStatus(status: TeamStatus): void {
    this.status = status
    this.watchRojo()
    this.publish()
  }

  private send(message: Record<string, unknown>): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(message))
    return true
  }

  private onMessage(raw: string): void {
    const keys = this.keys
    if (!keys) return
    const m = JSON.parse(raw) as {
      t: string
      id: string
      from: string
      ref: string
      blob: string
      members: { id: string; blob: string }[]
      doc: RelayDoc
    }
    if (m.t === 'welcome') for (const member of m.members) this.onPresence(member.id, member.blob)
    else if (m.t === 'presence') this.onPresence(m.id, m.blob)
    else if (m.t === 'left') {
      const member = this.members.get(m.id)
      if (member) this.markOffline(member)
      for (const wait of [...this.pending.values()]) if (wait.to === m.id) wait.done({ ok: false, error: 'They went offline.' })
    } else if (m.t === 'doc') {
      const chat = readMeta(keys, m.doc, this.me)
      if (chat) this.chats.set(chat.id, chat)
    } else if (m.t === 'gone') this.chats.delete(m.id)
    else if (m.t === 'undelivered') this.pending.get(m.ref)?.done({ ok: false, error: 'They are offline.' })
    else if (m.t === 'message') {
      try {
        const text = open(keys.key, `message:${m.from}:${this.me}`, Buffer.from(m.blob, 'base64')).toString('utf8')
        void this.onDirect(m.from, JSON.parse(text) as Direct)
      } catch (err) {
        console.error('[team] unreadable message', err)
      }
    }
    this.publish()
  }

  private onPresence(id: string, blob: string): void {
    try {
      const text = open(this.keys!.key, `presence:${id}`, Buffer.from(blob, 'base64')).toString('utf8')
      this.members.set(id, { id, online: true, lastSeen: Date.now(), ...(JSON.parse(text) as Presence) })
    } catch (err) {
      console.error('[team] unreadable presence', err)
    }
  }

  private markOffline(member: TeamMember): void {
    if (!member.online) return
    member.online = false
    member.lastSeen = Date.now()
    member.projects = []
  }

  // ---- what we say about ourselves -----------------------------------------------

  private onHook(terminalId: string, event: HookEvent): void {
    const { hook_event_name: name, session_id: id } = event
    if (!id) return
    const before = this.sessions.get(terminalId)
    if (name === 'SessionEnd') this.sessions.delete(terminalId)
    else {
      const session: TeamSession =
        before?.id === id ? { ...before } : { id, title: '', working: false, lastPrompt: null, promptAt: null }
      if (name === 'UserPromptSubmit') {
        session.working = true
        session.lastPrompt = redact(event.prompt ?? '').slice(0, 2000)
        session.promptAt = Date.now()
      } else session.working = false
      this.sessions.set(terminalId, session)
    }
    this.touch()
    this.sync()
  }

  /** A terminal going quiet is when its transcript is certainly written out. */
  private onActivity(): void {
    const states = attentionWatcher.states()
    let settled = false
    for (const [id, state] of Object.entries(states)) {
      if (state.activity === 'busy') this.busy.add(id)
      else if (this.busy.delete(id)) settled = true
    }
    this.touch()
    if (settled) this.sync()
  }

  /** Settings or projects were edited. */
  stateChanged(): void {
    this.watchRojo()
    this.touch()
    this.sync()
  }

  private shared(): { project: Project; keys: string[] }[] {
    return loadState()
      .projects.filter((p) => p.team.shared)
      .map((project) => ({ project, keys: projectKeys(project) }))
  }

  private watchRojo(): void {
    if (this.status === 'online' && this.shared().length > 0) rojoWatch.start(() => loadState().projects)
    else rojoWatch.stop()
  }

  private describe({ project, keys }: { project: Project; keys: string[] }): TeamProject {
    const { terminals } = loadState()
    const running = terminals.filter((t) => t.projectId === project.id && ptyManager.status(t.id) === 'running')
    const activity = attentionWatcher.states()
    return {
      keys,
      name: project.name,
      open: running.length > 0,
      sessions: running
        .filter((t) => this.sessions.has(t.id) || (t.command && isClaudeCommand(t.command)))
        .map((t) => {
          const known = this.sessions.get(t.id)
          if (known) return { ...known, title: t.title }
          // No prompt yet, or a session started with settings of its own.
          return { id: t.id, title: t.title, working: activity[t.id]?.activity === 'busy', lastPrompt: null, promptAt: null }
        }),
      rojo: rojoWatch.get(project.id)
    }
  }

  /** Something may have changed; say so once, after this round of events. */
  private touch(): void {
    if (this.touched || !this.keys) return
    this.touched = true
    setImmediate(() => {
      this.touched = false
      if (!this.keys || this.status !== 'online') return
      const presence: Presence = {
        name: this.who().name,
        allowRojoStop: loadState().settings.teamAllowRojoStop,
        projects: this.shared().map((s) => this.describe(s))
      }
      const text = JSON.stringify(presence)
      if (text === this.lastPresence) return
      const blob = seal(this.keys.key, `presence:${this.me}`, Buffer.from(text)).toString('base64')
      if (this.send({ t: 'presence', blob })) this.lastPresence = text
      this.publish()
    })
  }

  // ---- chats ------------------------------------------------------------------

  private async loadChats(): Promise<void> {
    const keys = this.keys
    if (!keys) return
    try {
      const { docs } = (await (await relayFetch(keys, '/docs')).json()) as { docs: RelayDoc[] }
      if (keys !== this.keys) return
      this.chats = new Map(docs.map((d) => readMeta(keys, d, this.me)).filter((c) => c !== null).map((c) => [c.id, c]))
    } catch (err) {
      this.error = messageOf(err)
    }
    this.publish()
  }

  /** One pass at a time; anything that happens meanwhile earns one more. */
  private sync(): void {
    if (!this.keys || this.status !== 'online') return
    if (this.syncing) {
      this.syncAgain = true
      return
    }
    this.syncing = true
    void this.chatSync
      .run(this.keys, this.who(), this.shared())
      .then(
        () => (this.error = null),
        (err) => (this.error = `Chats are not up to date: ${messageOf(err)}`)
      )
      .finally(() => {
        this.syncing = false
        this.publish()
        if (!this.syncAgain) return
        this.syncAgain = false
        this.sync()
      })
  }

  async readChat(id: string): Promise<{ ok: boolean; entries: TeamChatEntry[]; error?: string }> {
    try {
      if (!this.keys) throw new Error('You are not in a team.')
      return { ok: true, entries: toEntries(await download(this.keys, id)).slice(-600) }
    } catch (err) {
      return { ok: false, entries: [], error: messageOf(err) }
    }
  }

  /** Copy a chat here and hand back the id to resume it with. */
  async continueChat(id: string, projectId: string): Promise<{ ok: boolean; sessionId?: string; error?: string }> {
    try {
      const project = loadState().projects.find((p) => p.id === projectId)
      if (!this.keys || !project) throw new Error('That project is not here any more.')
      return { ok: true, sessionId: placeTranscript(await download(this.keys, id), project.path) }
    } catch (err) {
      return { ok: false, error: messageOf(err) }
    }
  }

  // ---- asking a teammate's copy to do something ------------------------------------

  private direct(to: string, message: Direct): boolean {
    const blob = seal(this.keys!.key, `message:${this.me}:${to}`, Buffer.from(JSON.stringify(message))).toString('base64')
    return this.send({ t: 'send', to, ref: message.ref, blob })
  }

  stopRojo(memberId: string, keys: string[]): Promise<Result> {
    return new Promise((resolve) => {
      const ref = randomUUID()
      const deadline = setTimeout(() => done({ ok: false, error: 'Their Deeproject did not answer.' }), REPLY_MS)
      const done = (result: Result): void => {
        clearTimeout(deadline)
        this.pending.delete(ref)
        resolve(result)
      }
      this.pending.set(ref, { to: memberId, done })
      if (!this.keys || !this.direct(memberId, { kind: 'rojo-stop', ref, at: Date.now(), keys })) {
        done({ ok: false, error: 'You are not connected to the team.' })
      }
    })
  }

  private async onDirect(from: string, message: Direct): Promise<void> {
    // The relay cannot forge a message, but it could repeat an old one.
    if (Math.abs(Date.now() - message.at) > MAX_MESSAGE_AGE || this.handled.has(message.ref + message.kind)) return
    this.handled.add(message.ref + message.kind)
    if (message.kind === 'rojo-stopped') {
      const wait = this.pending.get(message.ref)
      if (wait?.to === from) wait.done({ ok: message.ok, error: message.error })
      return
    }
    const target = this.shared().find((s) => sameProject(s.keys, message.keys))
    let result: Result
    if (!target) result = { ok: false, error: 'They no longer share that project.' }
    else if (!loadState().settings.teamAllowRojoStop) result = { ok: false, error: 'They have turned off remote disconnect.' }
    else {
      result = await rojoWatch.disconnect(target.project.id)
      if (result.ok) {
        this.emit('rojo-stopped', { by: this.members.get(from)?.name ?? 'A teammate', project: target.project.name })
      }
    }
    if (this.keys) this.direct(from, { kind: 'rojo-stopped', ref: message.ref, at: Date.now(), ...result })
  }

  // ---- for the window ---------------------------------------------------------------

  state(): TeamState {
    const { projects } = loadState()
    const inTeam = this.keys !== null
    return {
      status: this.status,
      error: this.error,
      me: this.me,
      relay: this.keys?.url ?? null,
      members: [...this.members.values()],
      chats: [...this.chats.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      mine: inTeam ? Object.fromEntries(this.shared().map((s) => [s.project.id, this.describe(s)])) : {},
      keysByProject: inTeam ? Object.fromEntries(projects.map((p) => [p.id, projectKeys(p)])) : {}
    }
  }

  private publish(): void {
    this.emit('update', this.state())
  }
}

export const teamService = new TeamService()
