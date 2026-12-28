/*
  Deeproject team relay.

  Passes messages between teammates' copies of Deeproject and keeps the shared
  Claude chats so one can be read while its owner is offline. Everything it
  handles is encrypted by the app with a key that only the invite code carries:
  this server sees team ids, sizes and times, never names, prompts or code.

  One process, files on disk, one dependency.

    PORT              8790
    DATA_DIR          ./data
    RELAY_CREATE_KEY  required to register a new team; unset = anyone may
    TEAM_QUOTA_MB     2048
    DOC_TTL_DAYS      60
*/
import { createServer } from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const ID = /^[0-9a-f]{32}$/
const MAX_BODY = 24 * 1024 * 1024
const MAX_META = 32 * 1024
const MAX_SOCKET_MESSAGE = 512 * 1024
const MAX_SEGMENTS = 20_000
const HEARTBEAT_MS = 25_000

const sha = (value) => createHash('sha256').update(value).digest()
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b)

export function startRelay(options = {}) {
  const dataDir = resolve(options.dataDir ?? process.env.DATA_DIR ?? './data')
  const createKey = options.createKey ?? process.env.RELAY_CREATE_KEY ?? ''
  const quota = Number(options.quotaMb ?? process.env.TEAM_QUOTA_MB ?? 2048) * 1024 * 1024
  const ttl = Number(options.ttlDays ?? process.env.DOC_TTL_DAYS ?? 60) * 86_400_000
  mkdirSync(dataDir, { recursive: true })

  /** team -> member id -> { socket, blob } */
  const rooms = new Map()
  /** team -> bytes stored, counted once and then kept up to date */
  const usage = new Map()

  // ---- documents ------------------------------------------------------------
  const teamDir = (team) => join(dataDir, team)
  const docDir = (team, doc) => join(teamDir(team), 'docs', doc)
  const segmentName = (n) => String(n).padStart(6, '0')

  function writeAtomic(file, data) {
    writeFileSync(`${file}.tmp`, data)
    renameSync(`${file}.tmp`, file)
  }

  function describe(team, doc) {
    const dir = docDir(team, doc)
    if (!existsSync(join(dir, 'meta'))) return null
    let segments = 0
    let bytes = 0
    for (const name of readdirSync(dir)) {
      if (!/^\d{6}$/.test(name)) continue
      segments++
      bytes += statSync(join(dir, name)).size
    }
    return {
      id: doc,
      segments,
      bytes,
      updatedAt: Math.round(statSync(join(dir, 'meta')).mtimeMs),
      meta: readFileSync(join(dir, 'meta')).toString('base64')
    }
  }

  function listDocs(team) {
    const dir = join(teamDir(team), 'docs')
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter((d) => ID.test(d)).map((d) => describe(team, d)).filter(Boolean)
  }

  function used(team) {
    if (!usage.has(team)) usage.set(team, listDocs(team).reduce((sum, d) => sum + d.bytes, 0))
    return usage.get(team)
  }

  function dropDoc(team, doc) {
    const known = describe(team, doc)
    if (known) usage.set(team, Math.max(0, used(team) - known.bytes))
    rmSync(docDir(team, doc), { recursive: true, force: true })
    broadcast(team, { t: 'gone', id: doc })
  }

  function expire() {
    for (const team of readdirSync(dataDir)) {
      if (!ID.test(team)) continue
      for (const doc of listDocs(team)) if (Date.now() - doc.updatedAt > ttl) dropDoc(team, doc.id)
    }
  }

  // ---- auth -----------------------------------------------------------------
  function authorised(team, header) {
    const file = join(teamDir(team), 'auth')
    if (!ID.test(team) || !existsSync(file)) return false
    return same(readFileSync(file), sha(String(header ?? '').replace(/^Bearer /, '')))
  }

  // ---- http -----------------------------------------------------------------
  function reply(res, status, body) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body ?? {}))
    res.writeHead(status, {
      'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
      'Content-Length': data.length,
      'Cache-Control': 'no-store'
    })
    res.end(data)
  }

  function readBody(req) {
    return new Promise((ok, no) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY) {
          no(Object.assign(new Error('too large'), { status: 413 }))
          req.destroy()
        } else chunks.push(chunk)
      })
      req.on('end', () => ok(Buffer.concat(chunks)))
      req.on('error', no)
    })
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://relay')
    if (url.pathname === '/healthz') return reply(res, 200, { ok: true })

    if (req.method === 'POST' && url.pathname === '/v1/teams') {
      if (createKey && !same(sha(String(req.headers['x-create-key'] ?? '')), sha(createKey))) {
        return reply(res, 403, { error: 'This relay needs its access key to create a team.' })
      }
      const { team, auth } = JSON.parse((await readBody(req)).toString('utf8'))
      if (!ID.test(team) || typeof auth !== 'string' || auth.length < 32) return reply(res, 400, { error: 'bad request' })
      if (existsSync(join(teamDir(team), 'auth'))) return reply(res, 409, { error: 'That team already exists.' })
      mkdirSync(teamDir(team), { recursive: true })
      writeAtomic(join(teamDir(team), 'auth'), sha(auth))
      return reply(res, 201, { ok: true })
    }

    const match = url.pathname.match(/^\/v1\/teams\/([0-9a-f]{32})\/docs(?:\/([0-9a-f]{32})(?:\/segments(?:\/(\d+))?)?)?$/)
    if (!match || !authorised(match[1], req.headers.authorization)) return reply(res, 404, { error: 'not found' })
    const [, team, doc, number] = match

    if (req.method === 'GET' && !doc) return reply(res, 200, { docs: listDocs(team) })
    if (req.method === 'DELETE' && doc) {
      dropDoc(team, doc)
      return reply(res, 200, { ok: true })
    }

    if (req.method === 'GET' && doc) {
      const known = describe(team, doc)
      if (!known) return reply(res, 404, { error: 'not found' })
      const from = Math.max(0, Number(url.searchParams.get('from') ?? 0) || 0)
      // Handed over in pages, so one long chat never has to fit in memory.
      const parts = []
      let size = 0
      let next = from
      for (; next < known.segments && size < 8 * 1024 * 1024; next++) {
        const body = readFileSync(join(docDir(team, doc), segmentName(next)))
        const head = Buffer.alloc(4)
        head.writeUInt32BE(body.length)
        parts.push(head, body)
        size += body.length
      }
      res.setHeader('X-Next', String(next))
      res.setHeader('X-Segments', String(known.segments))
      return reply(res, 200, Buffer.concat(parts))
    }

    // Body: u32 length of the description, the description, then the segment.
    if (req.method === 'PUT' && doc && number !== undefined) {
      const body = await readBody(req)
      const metaLength = body.length >= 4 ? body.readUInt32BE(0) : -1
      if (metaLength < 1 || metaLength > MAX_META || body.length < 4 + metaLength) return reply(res, 400, { error: 'bad request' })
      const segment = body.subarray(4 + metaLength)
      const have = describe(team, doc)?.segments ?? 0
      // Appending out of order would corrupt the chat; the app starts over.
      if (Number(number) !== have) return reply(res, 409, { error: 'out of order', segments: have })
      if (have >= MAX_SEGMENTS || used(team) + segment.length > quota) {
        return reply(res, 507, { error: 'This team has used all of its space on the relay.' })
      }
      mkdirSync(docDir(team, doc), { recursive: true })
      writeAtomic(join(docDir(team, doc), segmentName(have)), segment)
      writeAtomic(join(docDir(team, doc), 'meta'), body.subarray(4, 4 + metaLength))
      usage.set(team, used(team) + segment.length)
      const now = describe(team, doc)
      broadcast(team, { t: 'doc', doc: now })
      return reply(res, 200, { segments: now.segments })
    }
    return reply(res, 405, { error: 'not allowed' })
  }

  const server = createServer((req, res) => {
    route(req, res).catch((err) => {
      if (!res.headersSent && !res.destroyed) reply(res, err.status ?? (err instanceof SyntaxError ? 400 : 500), { error: 'failed' })
      if (!err.status && !(err instanceof SyntaxError)) console.error(err)
    })
  })

  // ---- live connection --------------------------------------------------------
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_SOCKET_MESSAGE })

  function broadcast(team, message, except) {
    const text = JSON.stringify(message)
    for (const [id, member] of rooms.get(team) ?? []) {
      if (id !== except && member.socket.readyState === 1) member.socket.send(text)
    }
  }

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://relay')
    const match = url.pathname.match(/^\/v1\/teams\/([0-9a-f]{32})\/socket$/)
    const member = url.searchParams.get('member') ?? ''
    if (!match || !ID.test(member) || !authorised(match[1], req.headers.authorization)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => join_(match[1], member, ws))
  })

  function join_(team, id, ws) {
    if (!rooms.has(team)) rooms.set(team, new Map())
    const room = rooms.get(team)
    // The same person reconnecting replaces the connection that went stale.
    room.get(id)?.socket.close(4000, 'replaced')
    const self = { socket: ws, blob: null }
    room.set(id, self)
    ws.alive = true
    ws.on('pong', () => (ws.alive = true))
    ws.on('error', () => ws.terminate())
    ws.send(JSON.stringify({
      t: 'welcome',
      members: [...room].filter(([other, m]) => other !== id && m.blob).map(([other, m]) => ({ id: other, blob: m.blob }))
    }))
    ws.on('message', (raw) => {
      let message
      try {
        message = JSON.parse(raw.toString('utf8'))
      } catch {
        return
      }
      if (message.t === 'presence' && typeof message.blob === 'string') {
        self.blob = message.blob
        broadcast(team, { t: 'presence', id, blob: message.blob }, id)
      } else if (message.t === 'send' && typeof message.blob === 'string') {
        const target = room.get(message.to)
        if (target?.socket.readyState === 1) {
          target.socket.send(JSON.stringify({ t: 'message', from: id, blob: message.blob }))
        } else {
          ws.send(JSON.stringify({ t: 'undelivered', to: message.to, ref: message.ref }))
        }
      }
    })
    ws.on('close', () => {
      if (room.get(id) !== self) return
      room.delete(id)
      if (room.size === 0) rooms.delete(team)
      broadcast(team, { t: 'left', id })
    })
  }

  // A laptop that goes to sleep never says goodbye; an unanswered ping does.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate()
      else {
        ws.alive = false
        ws.ping()
      }
    }
  }, options.heartbeatMs ?? HEARTBEAT_MS)
  const sweep = setInterval(expire, 6 * 3_600_000)
  expire()

  return new Promise((ok) => {
    server.listen(options.port ?? Number(process.env.PORT ?? 8790), options.host ?? '0.0.0.0', () =>
      ok({
        port: server.address().port,
        close: () =>
          new Promise((done) => {
            clearInterval(heartbeat)
            clearInterval(sweep)
            for (const ws of wss.clients) ws.terminate()
            server.close(done)
            server.closeAllConnections()
          })
      })
    )
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const relay = await startRelay()
  console.log(`relay listening on ${relay.port}`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void relay.close().then(() => process.exit(0)))
}
