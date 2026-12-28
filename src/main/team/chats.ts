import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { Project, TeamChat } from '@shared/types'
import { encodeProjectPath, findTranscriptFolder } from '../transfer'
import { docId, open, seal, type TeamKeys } from './crypto'
import { localise, readFacts, redact, type TranscriptFacts } from './transcript'

/*
  Shared chats. Each transcript is copied to the relay in encrypted pieces, only
  ever adding what is new, so following a long conversation costs next to
  nothing. What has been sent is remembered on disk; if the relay disagrees, the
  copy is thrown away and sent again.
*/

const SLICE = 4 * 1024 * 1024
const MAX_CHATS = 20
const MAX_AGE = 30 * 86_400_000

interface Sent {
  projectId: string
  sessionId: string
  offset: number
  segments: number
  facts: TranscriptFacts
}

interface Meta {
  member: string
  memberName: string
  keys: string[]
  project: string
  sessionId: string
  title: string
  lastPrompt: string | null
  updatedAt: number
}

export interface RelayDoc {
  id: string
  bytes: number
  meta: string
}

export interface Who {
  id: string
  name: string
}

class RelayError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

export async function relayFetch(keys: TeamKeys, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${keys.url}/v1/teams/${keys.team}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${keys.auth}` },
    signal: AbortSignal.timeout(60_000)
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    throw new RelayError(body.error ?? `The relay answered ${response.status}.`, response.status)
  }
  return response
}

export function readMeta(keys: TeamKeys, doc: RelayDoc, me: string): TeamChat | null {
  try {
    const meta = JSON.parse(open(keys.key, `meta:${doc.id}`, Buffer.from(doc.meta, 'base64')).toString('utf8')) as Meta
    return {
      id: doc.id,
      memberId: meta.member,
      memberName: meta.memberName,
      mine: meta.member === me,
      keys: meta.keys,
      project: meta.project,
      sessionId: meta.sessionId,
      title: meta.title,
      lastPrompt: meta.lastPrompt,
      updatedAt: meta.updatedAt,
      bytes: doc.bytes
    }
  } catch {
    return null
  }
}

export async function download(keys: TeamKeys, doc: string): Promise<string> {
  const parts: string[] = []
  for (let from = 0, total = 1; from < total; ) {
    const response = await relayFetch(keys, `/docs/${doc}?from=${from}`)
    total = Number(response.headers.get('x-segments'))
    const next = Number(response.headers.get('x-next'))
    const body = Buffer.from(await response.arrayBuffer())
    for (let at = 0; at < body.length; from++) {
      const length = body.readUInt32BE(at)
      const sealed = body.subarray(at + 4, at + 4 + length)
      parts.push(gunzipSync(open(keys.key, `segment:${doc}:${from}`, sealed)).toString('utf8'))
      at += 4 + length
    }
    if (from !== next || (from < total && body.length === 0)) throw new Error('The chat arrived incomplete.')
  }
  return parts.join('')
}

/** Put a teammate's chat where this machine's Claude will find it. */
export function placeTranscript(text: string, projectPath: string): string {
  const encoded = encodeProjectPath(projectPath)
  const folder = findTranscriptFolder(encoded) ?? join(app.getPath('home'), '.claude', 'projects', encoded)
  mkdirSync(folder, { recursive: true })
  // Always a new id: continuing must never write over a chat already here.
  const id = randomUUID()
  writeFileSync(join(folder, `${id}.jsonl`), localise(text, projectPath, id), 'utf8')
  return id
}

/** Whole lines only: Claude may be half way through writing the last one. */
function readSlice(file: string, offset: number): Buffer {
  const fd = openSync(file, 'r')
  try {
    for (let size = SLICE; ; size *= 2) {
      const buffer = Buffer.alloc(size)
      const got = readSync(fd, buffer, 0, size, offset)
      const end = buffer.subarray(0, got).lastIndexOf(10)
      // A single line longer than the slice: read further before giving up.
      if (end < 0 && got === size && size < 64 * 1024 * 1024) continue
      return buffer.subarray(0, end + 1)
    }
  } finally {
    closeSync(fd)
  }
}

export class ChatSync {
  private sent: Record<string, Sent> | null = null

  private path(): string {
    return join(app.getPath('userData'), 'team-sync.json')
  }

  private records(): Record<string, Sent> {
    if (this.sent) return this.sent
    try {
      this.sent = JSON.parse(readFileSync(this.path(), 'utf8')) as Record<string, Sent>
    } catch {
      this.sent = {}
    }
    return this.sent
  }

  private save(): void {
    writeFileSync(`${this.path()}.tmp`, JSON.stringify(this.records()))
    renameSync(`${this.path()}.tmp`, this.path())
  }

  reset(): void {
    this.sent = {}
    this.save()
  }

  /** Bring the relay in line with what is shared now, withdrawals included. */
  async run(keys: TeamKeys, me: Who, shared: { project: Project; keys: string[] }[]): Promise<void> {
    for (const [doc, record] of Object.entries(this.records())) {
      if (shared.some((s) => s.project.id === record.projectId)) continue
      await relayFetch(keys, `/docs/${doc}`, { method: 'DELETE' })
      delete this.records()[doc]
      this.save()
    }
    for (const { project, keys: projectKeys } of shared) {
      const folder = findTranscriptFolder(encodeProjectPath(project.path))
      if (!folder || !existsSync(folder)) continue
      const files = readdirSync(folder)
        .filter((name) => /^[0-9a-f-]{36}\.jsonl$/.test(name))
        .map((name) => ({ name, stat: statSync(join(folder, name)) }))
        .filter((f) => Date.now() - f.stat.mtimeMs < MAX_AGE)
        .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
        .slice(0, MAX_CHATS)
      for (const file of files) {
        await this.push(keys, me, project, projectKeys, join(folder, file.name), file.name.slice(0, -6), file.stat)
      }
    }
  }

  private async push(
    keys: TeamKeys,
    me: Who,
    project: Project,
    projectKeys: string[],
    file: string,
    sessionId: string,
    stat: { size: number; mtimeMs: number }
  ): Promise<void> {
    const doc = docId(keys.key, me.id, sessionId)
    const fresh = (): Sent => ({
      projectId: project.id,
      sessionId,
      offset: 0,
      segments: 0,
      facts: { title: null, firstPrompt: null, lastPrompt: null }
    })
    let record = this.records()[doc] ?? fresh()
    if (record.offset > stat.size) {
      // Rewritten shorter, so what was sent no longer matches.
      await relayFetch(keys, `/docs/${doc}`, { method: 'DELETE' })
      record = fresh()
    }
    let restarted = false
    while (record.offset < stat.size) {
      const slice = readSlice(file, record.offset)
      if (slice.length === 0) return
      const text = redact(slice.toString('utf8'))
      const facts = { ...record.facts }
      readFacts(text, facts)
      const meta: Meta = {
        member: me.id,
        memberName: me.name,
        keys: projectKeys,
        project: project.name,
        sessionId,
        title: facts.title ?? facts.firstPrompt ?? 'Untitled chat',
        lastPrompt: facts.lastPrompt,
        updatedAt: Math.round(stat.mtimeMs)
      }
      const head = seal(keys.key, `meta:${doc}`, Buffer.from(JSON.stringify(meta)))
      const length = Buffer.alloc(4)
      length.writeUInt32BE(head.length)
      const body = seal(keys.key, `segment:${doc}:${record.segments}`, gzipSync(Buffer.from(text, 'utf8')))
      try {
        await relayFetch(keys, `/docs/${doc}/segments/${record.segments}`, {
          method: 'PUT',
          body: new Uint8Array(Buffer.concat([length, head, body]))
        })
      } catch (err) {
        if (!(err instanceof RelayError) || err.status !== 409 || restarted) throw err
        await relayFetch(keys, `/docs/${doc}`, { method: 'DELETE' })
        record = fresh()
        restarted = true
        continue
      }
      record = { ...record, facts, offset: record.offset + slice.length, segments: record.segments + 1 }
      this.records()[doc] = record
      this.save()
    }
  }
}
