/**
 * Checks the standing agent: that draft mode actually withholds the tools that
 * talk to reporters, that a run is wired up properly, and that turning it on
 * does not triage the entire back catalogue.
 *
 *   node_modules/electron/dist/electron.exe scripts/triage-test.cjs --user-data-dir=<dir>
 *
 * Runs under Electron because the tool server and the store both want app
 * paths. No Claude is invoked: the run is pointed at a stand-in command that
 * echoes what it was given, which is what the mechanics need to prove.
 */
const { app } = require('electron')
const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const outDir = join(root, 'node_modules', '.cache', 'triage-test')
mkdirSync(outDir, { recursive: true })
const tsconfigPath = join(outDir, 'tsconfig.json')
writeFileSync(
  tsconfigPath,
  JSON.stringify({
    compilerOptions: {
      outDir,
      rootDir: join(root, 'src'),
      module: 'commonjs',
      target: 'es2022',
      moduleResolution: 'node',
      skipLibCheck: true,
      esModuleInterop: true,
      strict: true,
      baseUrl: root,
      paths: { '@shared/*': ['src/shared/*'] },
      typeRoots: [join(root, 'node_modules', '@types')],
      types: ['node']
    },
    files: [
        join(root, 'src', 'main', 'triage.ts'),
        join(root, 'src', 'main', 'mcp.ts'),
        join(root, 'src', 'main', 'store.ts'),
        join(root, 'src', 'main', 'discord.ts')
      ]
  })
)
try {
  execFileSync(
    process.execPath,
    [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', tsconfigPath],
    { stdio: 'inherit', cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
  )
} catch {
  console.error('compile failed; see the errors above')
  process.exit(1)
}

/*
  tsc rewrites types, not import paths: `@shared/defaults` is a real runtime
  require in the emitted store.js, and nothing outside Vite knows what it means.
  Teach the loader the same mapping the tsconfig declares.
*/
const Module = require('node:module')
const resolve_ = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith('@shared/')) {
    return resolve_.call(this, join(outDir, 'shared', request.slice('@shared/'.length)), ...rest)
  }
  return resolve_.call(this, request, ...rest)
}

/*
  The stand-in for Claude: it reads the prompt from stdin and reports what it
  was given, which is everything the run mechanics need to prove without
  spending a real session.

  A file rather than an inline `node -e` program. The obvious inline version
  contains `=>`, and the command goes through cmd.exe, which reads the `>` as a
  redirect long before node ever sees it.
*/
const standIn = join(outDir, 'stand-in.cjs')
writeFileSync(
  standIn,
  [
    "let d = ''",
    "process.stdin.on('data', (c) => { d += c })",
    "process.stdin.on('end', () => {",
    "  console.log('PROMPT:' + d.trim())",
    "  console.log('CWD:' + process.cwd())",
    "  console.log('ARGS:' + process.argv.slice(2).join(' '))",
    '  process.exit(0)',
    '})'
  ].join('\n')
)

let failures = 0
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`}`
  )
}

let configPath = ''

async function main() {
  const store = require(join(outDir, 'main', 'store.js'))
  const mcp = require(join(outDir, 'main', 'mcp.js'))
  const { triageWatcher } = require(join(outDir, 'main', 'triage.js'))

  store.initStore()
  await mcp.startMcpServer()

  // A project the watcher can actually run in: this repo.
  const state = store.loadState()
  const project = {
    id: 'p-triage-test',
    name: 'Triage test',
    path: root,
    color: '#7c8cff',
    emoji: '🐛',
    backgroundImage: null,
    backgroundOpacity: 0.18,
    backgroundBlur: 0,
    order: 0,
    collapsed: false,
    createdAt: Date.now(),
    lastOpenedAt: null,
    rojo: { projectFile: null, port: 34999, binary: null, autoStart: false },
    roblox: {
      placeFile: null,
      placeId: null,
      universeId: null,
      placeName: null,
      creatorType: 'user',
      creatorId: null
    },
    notion: { target: null, kind: null },
    discord: { channel: '900000000000000001', channelName: '#bugs' },
    triage: {
      enabled: true,
      intervalMinutes: 5,
      draft: true,
      prompt: 'Report {id} please.',
      command: `node "${standIn}"`,
      seen: []
    }
  }
  state.projects = [project]
  store.saveState(state, true)

  configPath = mcp.writeConfig(project.id)
  const draftPath = mcp.writeConfig(project.id, { draft: true })

  console.log('draft mode withholds the tools that talk to reporters:')
  const full = require(configPath).mcpServers['deeproject-tasks']
  const draft = require(draftPath).mcpServers['deeproject-tasks']

  const listOf = async (server) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: server.headers.Authorization },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    const body = await r.json()
    return body.result.tools.map((t) => t.name)
  }

  const fullTools = await listOf(full)
  const draftTools = await listOf(draft)
  const writes = ['create_bug_report', 'reply_to_bug_report', 'update_bug_report']

  check(
    'a normal session is offered them',
    writes.every((w) => fullTools.includes(w)),
    true
  )
  check(
    'a draft session is not',
    writes.some((w) => draftTools.includes(w)),
    false
  )
  check(
    'and keeps everything else',
    draftTools.includes('create_task') && draftTools.includes('get_bug_report'),
    true
  )

  const callOn = async (server, name) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: server.headers.Authorization },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name, arguments: { title: 'x', body: 'y', id: 'z' } }
      })
    })
    return (await r.json()).result
  }

  // Asking anyway is the case that matters: the list is a courtesy, the
  // refusal is the control.
  for (const name of writes) {
    const result = await callOn(draft, name)
    const refused =
      result.isError === true && /may not write to Discord/.test(result.content[0].text)
    check(`calling ${name} anyway is refused`, refused, true)
  }
  const normal = await callOn(full, 'create_bug_report')
  check(
    'a normal session gets a real answer, not the refusal',
    /may not write to Discord/.test(normal.content[0].text),
    false
  )

  console.log('\nturning it on adopts what is already there:')
  process.env.DEEPROJECT_DISCORD_FIXTURE = '1'
  const { listPosts } = require(join(outDir, 'main', 'discord.js'))
  const board = await listPosts(project.discord.channel, false)
  await triageWatcher['sweepProject'](store.loadState().projects[0])
  const afterFirst = store.loadState().projects[0].triage.seen
  check(
    'every existing report is marked handled',
    afterFirst.length,
    board.posts.length
  )
  check('and nothing was run for them', triageWatcher.history().length, 0)

  console.log('\na run reaches the command with the prompt and the folder:')
  await triageWatcher.run(store.loadState().projects[0], 'fixture-1', 'Ui Bug Mobile')
  const run = triageWatcher.history()[0]
  if (run?.status !== 'done') console.log('    run error:', run?.error, '| output:', run?.output)
  check('it finished', run?.status, 'done')
  check('the report id was substituted into the prompt', /PROMPT:Report fixture-1 please\./.test(run?.output ?? ''), true)
  check('it ran in the project folder', run?.output.includes(`CWD:${root}`), true)

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
}

// An exception inside whenReady would otherwise leave Electron running with an
// empty screen and an empty stdout, which is indistinguishable from a hang.
app.whenReady().then(async () => {
  const bail = setTimeout(() => {
    console.error('timed out')
    app.exit(1)
  }, 120_000)
  try {
    await main()
  } catch (err) {
    console.error(err)
    failures++
  }
  clearTimeout(bail)
  app.exit(failures === 0 ? 0 : 1)
})
