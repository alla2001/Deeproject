/*
  Tests for creative questions and decisions: npm run test:creative
  Runs the real store with the session's hooks played by hand.
*/
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const esbuild = require('esbuild')

const root = path.resolve(__dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'deeproject-creative-'))
after(() => fs.rmSync(temp, { recursive: true, force: true }))

// Electron is not running here; the only thing asked of it is where files go.
const load = Module._load
Module._load = function (name, ...rest) {
  if (name === 'electron') return { app: { getPath: () => temp } }
  return load.call(this, name, ...rest)
}
const outfile = path.join(temp, 'creative.cjs')
esbuild.buildSync({
  entryPoints: [path.join(root, 'src/main/creative.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  external: ['electron']
})

let creative, describeDecisions, typed
let n = 0
let P
const reopen = () => {
  delete require.cache[outfile]
  ;({ creative, describeDecisions } = require(outfile))
  typed = []
  creative.start({
    write: (id, data) => {
      typed.push([id, data])
      creative.onInput(id, data)
    },
    projectOf: () => P
  })
}
beforeEach(() => {
  P = `p${++n}`
  reopen()
})
const hook = (name, terminal = 't1', session = 's1') => creative.onHook(terminal, { hook_event_name: name, session_id: session })
const ask = (title = 'The dam', terminal = 't1') => creative.ask(P, terminal, [{ title, question: 'What should it feel like?' }])[0]
const context = (r) => r?.hookSpecificOutput?.additionalContext ?? ''

test('a waiting session is nudged, and the nudge carries the answer once', () => {
  hook('UserPromptSubmit')
  const q = ask()
  assert.equal(hook('Stop'), null)
  assert.equal(creative.answer(P, 't1', [{ id: q.id, answer: 'Like dread' }]), 'now')
  assert.equal(typed.length, 1)
  assert.match(typed[0][1], /\r$/)
  assert.match(context(hook('UserPromptSubmit')), /Answer: Like dread/)
  assert.equal(hook('Stop'), null)
  assert.equal(context(hook('UserPromptSubmit')), '')
})

test('a working session gets the answer when it would have stopped, and only then', () => {
  hook('UserPromptSubmit')
  const q = ask()
  assert.equal(creative.answer(P, 't1', [{ id: q.id, answer: 'Slow' }]), 'when-done')
  assert.deepEqual(typed, [])
  const stop = hook('Stop')
  assert.equal(stop.hookSpecificOutput.hookEventName, 'Stop')
  assert.match(context(stop), /Slow/)
  assert.equal(hook('Stop'), null)
})

test('a half-written prompt is never sent for the developer', () => {
  hook('UserPromptSubmit')
  const q = ask()
  hook('Stop')
  creative.onInput('t1', '\x1b[I')
  creative.onInput('t1', 'wait, also')
  assert.equal(creative.answer(P, 't1', [{ id: q.id, answer: 'Yes' }]), 'next-message')
  assert.deepEqual(typed, [])
  assert.match(context(hook('UserPromptSubmit')), /Answer: Yes/)
})

test('nothing is typed into a shell where Claude has gone', () => {
  hook('UserPromptSubmit')
  const q = ask()
  hook('Stop')
  hook('SessionEnd')
  assert.equal(creative.answer(P, 't1', [{ id: q.id, answer: 'Yes' }]), 'next-message')
  assert.deepEqual(typed, [])
})

test('answers for a closed session, or asked by nobody, go to the one in front', () => {
  const a = ask('One', 'gone')
  const b = ask('Two', null)
  hook('UserPromptSubmit', 't2')
  hook('Stop', 't2')
  creative.answer(P, 't2', [{ id: a.id, answer: 'A' }, { id: b.id, answer: null }])
  assert.deepEqual(typed.map((t) => t[0]), ['t2'])
  const got = context(hook('UserPromptSubmit', 't2'))
  assert.match(got, /Answer: A/)
  assert.match(got, /skipped/)
})

test('everything survives a restart, undelivered answers included', () => {
  const q = ask()
  ask('Still open')
  creative.answer(P, 't1', [{ id: q.id, answer: 'Kept' }])
  reopen()
  assert.equal(creative.all()[P].length, 2)
  const got = context(hook('UserPromptSubmit'))
  assert.match(got, /Answer: Kept/)
  assert.match(got, /waiting for the developer \(1\): Still open/)
})

test('long answers are split between turns instead of being cut by Claude', () => {
  const ids = [1, 2, 3, 4].map((i) => ask(`Q${i}`).id)
  creative.answer(P, 't1', ids.map((id, i) => ({ id, answer: `${i}`.repeat(4000) })))
  const all = [context(hook('UserPromptSubmit'))]
  for (let r = hook('Stop'); r; r = hook('Stop')) all.push(context(r))
  assert.ok(all.every((t) => t.length <= 10000))
  for (let i = 0; i < 4; i++) assert.equal(all.filter((t) => t.includes(`${i}`.repeat(4000))).length, 1)
})

test('asking again about an open question replaces it; bad questions are refused', () => {
  const first = ask()
  creative.ask(P, 't1', [{ title: 'the DAM', question: 'Better wording?' }])
  const items = creative.list(P)
  assert.equal(items.length, 1)
  assert.equal(items[0].id, first.id)
  assert.equal(items[0].question, 'Better wording?')
  assert.throws(() => creative.ask(P, 't1', []))
  assert.throws(() => creative.ask(P, 't1', [{ title: 'x' }]))
  assert.throws(() => creative.ask('../x', 't1', [{ title: 'x', question: 'y' }]))
})

test('a changed decision keeps what it was and why it changed', () => {
  const d = creative.record(P, { title: 'Season', decision: 'Winter', reasoning: 'Lasts longer' })
  creative.record(P, { id: d.id, result: 'More visits' })
  creative.record(P, { id: d.id, decision: 'Spring', why_changed: 'Snow is over' })
  const [item] = JSON.parse(describeDecisions(creative.list(P)))
  assert.equal(item.decision, 'Spring')
  assert.equal(item.result, 'More visits')
  assert.equal(item.reasoning, 'Lasts longer')
  assert.deepEqual([item.earlier[0].decision, item.earlier[0].why_changed], ['Winter', 'Snow is over'])
})
