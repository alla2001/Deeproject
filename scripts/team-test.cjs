/*
  Tests for the team features that need no window: npm run test:team
  Bundles the real modules, with Electron's paths pointed at a temporary folder,
  and runs them against a real relay on this machine.
*/
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const esbuild = require('esbuild')
const WebSocket = require('ws')

const root = path.resolve(__dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'deeproject-team-'))
after(() => fs.rmSync(temp, { recursive: true, force: true }))

function load() {
  const outfile = path.join(temp, 'team.cjs')
  esbuild.buildSync({
    stdin: {
      contents: `
        export * as crypto from './src/main/team/crypto'
        export * as identity from './src/main/team/identity'
        export * as transcript from './src/main/team/transcript'
        export * as chats from './src/main/team/chats'
        export { sameProject } from './src/shared/teamMatch'
        export { encodeProjectPath } from './src/main/transfer'
        export { readProjectName } from './src/main/rojoWatch'`,
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    alias: { '@shared': path.join(root, 'src/shared') },
    external: ['koffi', 'electron']
  })
  return require(outfile)
}

// Electron is not running here; the only thing asked of it is where files go.
const Module = require('node:module')
const original = Module._load
Module._load = function (name, ...rest) {
  if (name === 'electron') {
    return { app: { getPath: (n) => path.join(temp, process.env.TEST_PC || 'a', n) }, safeStorage: {} }
  }
  return original.call(this, name, ...rest)
}
for (const pc of ['a', 'b']) fs.mkdirSync(path.join(temp, pc, 'userData'), { recursive: true })
const team = load()

const line = (o) => JSON.stringify(o)
const user = (text, extra = {}) => line({ type: 'user', uuid: text, cwd: 'C:\\theirs', sessionId: 'old', message: { role: 'user', content: text }, ...extra })
const reply = (content, extra = {}) => line({ type: 'assistant', message: { role: 'assistant', content }, ...extra })

async function relay(options = {}) {
  const { startRelay } = await import(pathToFileURL(path.join(root, 'relay/server.mjs')))
  return startRelay({ port: 0, host: '127.0.0.1', dataDir: fs.mkdtempSync(path.join(temp, 'relay-')), createKey: '', ...options })
}

async function newTeam(server, createKey) {
  const keys = team.crypto.openInvite(team.crypto.makeInvite(`http://127.0.0.1:${server.port}`))
  const response = await fetch(`${keys.url}/v1/teams`, {
    method: 'POST',
    headers: createKey ? { 'x-create-key': createKey } : {},
    body: JSON.stringify({ team: keys.team, auth: keys.auth })
  })
  return { keys, status: response.status }
}

test('an invite round-trips, and rubbish or plain http is refused', () => {
  const keys = team.crypto.openInvite(team.crypto.makeInvite('relay.example.com/'))
  assert.equal(keys.url, 'https://relay.example.com')
  assert.throws(() => team.crypto.openInvite('hello'), /invite code/)
  assert.throws(() => team.crypto.makeInvite('http://relay.example.com'), /https/)
})

test('a sealed blob opens only as what it was sealed as', () => {
  const { key } = team.crypto.openInvite(team.crypto.makeInvite('relay.example.com'))
  const blob = team.crypto.seal(key, 'presence:a', Buffer.from('hi'))
  assert.equal(team.crypto.open(key, 'presence:a', blob).toString(), 'hi')
  assert.throws(() => team.crypto.open(key, 'presence:b', blob))
  blob[blob.length - 1] ^= 1
  assert.throws(() => team.crypto.open(key, 'presence:a', blob))
})

test('one repository is recognised however it was cloned', () => {
  const want = 'github.com/alice/game'
  for (const url of ['https://github.com/Alice/Game.git', 'git@github.com:alice/game.git', 'ssh://git@github.com:22/alice/game', 'https://x@github.com/alice/game/']) {
    assert.equal(team.identity.normaliseRemote(url), want)
  }
  const { sameProject } = team
  assert.ok(sameProject(['git:a', 'name:x'], ['git:a', 'name:y']))
  assert.ok(!sameProject(['git:a', 'name:game'], ['git:b', 'name:game']))
  assert.ok(sameProject(['key:k', 'git:a'], ['key:k', 'git:b']))
  assert.ok(sameProject(['git:a', 'name:game'], ['name:game']))
})

test('a transcript is read as a conversation', () => {
  const text = [
    line({ type: 'ai-title', aiTitle: 'Fix the door' }),
    user('<command-name>/clear</command-name>'),
    user('fix the door'),
    line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'noise' }] } }),
    user('meta', { isMeta: true }),
    reply([{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls\nrm' } }]),
    '{ half a li'
  ].join('\n')
  const facts = { title: null, firstPrompt: null, lastPrompt: null }
  team.transcript.readFacts(text, facts)
  assert.deepEqual(facts, { title: 'Fix the door', firstPrompt: 'fix the door', lastPrompt: 'fix the door' })
  assert.deepEqual(team.transcript.toEntries(text).map((e) => [e.role, e.text]), [['user', 'fix the door'], ['assistant', 'Done.'], ['tool', 'Bash: ls']])
})

test('secrets are blanked and every line stays valid JSON', () => {
  const secrets = ['sk-ant-' + 'a'.repeat(40), 'ghp_' + 'b'.repeat(36), 'https://discord.com/api/webhooks/123/' + 'c'.repeat(60), '-----BEGIN PRIVATE KEY-----\nMII+/=\nabc\n-----END PRIVATE KEY-----', 'dpteam1.' + 'd'.repeat(60)]
  const out = team.transcript.redact(user(secrets.join(' and ')))
  const content = JSON.parse(out).message.content
  assert.equal(content, secrets.map(() => '[redacted]').join(' and '))
})

test('a transcript moved here points here and has no orphaned replies', () => {
  const text = [
    user('hello'),
    reply([{ type: 'thinking', thinking: 'hm', signature: 's' }], { uuid: 't', parentUuid: 'hello' }),
    reply([{ type: 'text', text: 'hi' }], { uuid: 'r', parentUuid: 't' })
  ].join('\n')
  const lines = team.transcript.localise(text, 'D:\\mine', 'new').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines.length, 2)
  assert.deepEqual([lines[0].cwd, lines[0].sessionId], ['D:\\mine', 'new'])
  assert.equal(lines[1].parentUuid, 'hello')
})

test('Rojo names are read from JSON and MessagePack', () => {
  assert.equal(team.readProjectName(Buffer.from('{"projectName":"Door"}')), 'Door')
  assert.equal(team.readProjectName(Buffer.from([0x81, 0xab, ...Buffer.from('projectName'), 0xa4, ...Buffer.from('Door')])), 'Door')
  assert.equal(team.readProjectName(Buffer.from('nothing')), null)
})

test('the relay turns away strangers and wrong access keys', async () => {
  const server = await relay({ createKey: 'letmein' })
  try {
    assert.equal((await newTeam(server, 'nope')).status, 403)
    const { keys, status } = await newTeam(server, 'letmein')
    assert.equal(status, 201)
    await assert.rejects(team.chats.relayFetch({ ...keys, auth: 'f'.repeat(64) }, '/docs'))
    assert.equal((await fetch(`${keys.url}/v1/teams/${keys.team}/docs/../auth`)).status, 404)
  } finally {
    await server.close()
  }
})

test('members see each other arrive, speak and leave', async () => {
  const server = await relay()
  const { keys } = await newTeam(server)
  const [a, b] = ['a'.repeat(32), 'b'.repeat(32)]
  const connect = async (id) => {
    const socket = new WebSocket(`${keys.url.replace('http', 'ws')}/v1/teams/${keys.team}/socket?member=${id}`, { headers: { Authorization: `Bearer ${keys.auth}` } })
    const inbox = []
    const waiting = []
    socket.on('message', (raw) => {
      const m = JSON.parse(raw)
      const w = waiting.shift()
      if (w) w(m)
      else inbox.push(m)
    })
    await new Promise((ok, no) => socket.once('open', ok).once('error', no))
    return { socket, next: () => (inbox.length ? Promise.resolve(inbox.shift()) : new Promise((ok) => waiting.push(ok))) }
  }
  try {
    const one = await connect(a)
    assert.deepEqual(await one.next(), { t: 'welcome', members: [] })
    one.socket.send(JSON.stringify({ t: 'presence', blob: 'A' }))
    one.socket.send(JSON.stringify({ t: 'send', to: b, ref: 'r', blob: 'x' }))
    assert.deepEqual(await one.next(), { t: 'undelivered', to: b, ref: 'r' })
    const two = await connect(b)
    assert.deepEqual(await two.next(), { t: 'welcome', members: [{ id: a, blob: 'A' }] })
    one.socket.send(JSON.stringify({ t: 'send', to: b, ref: 'r', blob: 'x' }))
    assert.deepEqual(await two.next(), { t: 'message', from: a, blob: 'x' })
    one.socket.close()
    assert.deepEqual(await two.next(), { t: 'left', id: a })
    two.socket.close()
  } finally {
    await server.close()
  }
})

test('a chat is shared, followed, picked up elsewhere, rebuilt and withdrawn', async () => {
  const dataDir = fs.mkdtempSync(path.join(temp, 'relay-'))
  const server = await relay({ dataDir })
  try {
    const { keys } = await newTeam(server)
    const me = { id: 'a'.repeat(32), name: 'Alla' }
    const projectPath = path.join(temp, 'Game')
    const shared = [{ project: { id: 'p', name: 'Game', path: projectPath }, keys: ['name:game'] }]
    const folder = path.join(temp, 'a', 'home', '.claude', 'projects', team.encodeProjectPath(projectPath))
    fs.mkdirSync(folder, { recursive: true })
    const file = path.join(folder, '11111111-1111-1111-1111-111111111111.jsonl')
    const big = 'x'.repeat(5 * 1024 * 1024)
    fs.writeFileSync(file, `${user('first prompt')}\n${user(big)}\n${user('sec`ond "prompt" é')}\n{"half`)

    const list = async () => (await (await team.chats.relayFetch(keys, '/docs')).json()).docs
    const sync = new team.chats.ChatSync()
    await sync.run(keys, me, shared)
    let [doc] = await list()
    let chat = team.chats.readMeta(keys, doc, me.id)
    assert.deepEqual([chat.title, chat.memberName, chat.mine], ['first prompt', 'Alla', true])
    assert.ok(!(await team.chats.download(keys, doc.id)).includes('half'))

    // Nothing readable may reach the relay's disk.
    const stored = fs.readdirSync(dataDir, { recursive: true }).map((f) => path.join(dataDir, f)).filter((f) => fs.statSync(f).isFile())
    assert.ok(stored.length >= 3)
    for (const f of stored) assert.ok(!/prompt|Game|Alla/.test(fs.readFileSync(f, 'latin1')), f)

    fs.writeFileSync(file, `${user('first prompt')}\n${user(big)}\n${user('sec`ond "prompt" é')}\n${user('third')}\n`)
    const before = doc.segments
    await sync.run(keys, me, shared)
    ;[doc] = await list()
    assert.equal(doc.segments, before + 1)
    assert.equal(team.chats.readMeta(keys, doc, me.id).lastPrompt, 'third')
    await sync.run(keys, me, shared)
    assert.equal((await list())[0].segments, before + 1)

    process.env.TEST_PC = 'b'
    const text = await team.chats.download(keys, doc.id)
    const id = team.chats.placeTranscript(text, 'D:\\Friend\\Game')
    const placed = fs.readFileSync(path.join(temp, 'b', 'home', '.claude', 'projects', 'D--Friend-Game', `${id}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(placed.length, 4)
    assert.ok(placed.every((l) => l.cwd === 'D:\\Friend\\Game' && l.sessionId === id))
    process.env.TEST_PC = 'a'

    // The relay lost its copy, so what this PC remembers sending is wrong.
    fs.rmSync(path.join(dataDir, keys.team, 'docs', doc.id), { recursive: true })
    fs.appendFileSync(file, `${user('fourth')}\n`)
    await sync.run(keys, me, shared)
    ;[doc] = await list()
    assert.match(await team.chats.download(keys, doc.id), /first prompt[\s\S]*fourth/)

    await sync.run(keys, me, [])
    assert.deepEqual(await list(), [])
  } finally {
    process.env.TEST_PC = 'a'
    await server.close()
  }
})
