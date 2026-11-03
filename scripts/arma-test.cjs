/**
 * Checks the Arma Reforger tools against the game and mods on this machine.
 *
 *   node_modules/electron/dist/electron.exe scripts/arma-test.cjs --user-data-dir=<dir>
 *
 * Real data rather than fixtures, because the bug worth guarding against is one
 * only real data shows: a source spread over several archives, with the
 * scripts in one that is not the first.
 */
const { app } = require('electron')
const { execFileSync } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const outDir = join(root, 'node_modules', '.cache', 'arma-test')
mkdirSync(outDir, { recursive: true })
writeFileSync(
  join(outDir, 'tsconfig.json'),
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
      join(root, 'src', 'main', 'arma.ts'),
      join(root, 'src', 'main', 'mcp.ts'),
      join(root, 'src', 'main', 'store.ts')
    ]
  })
)
try {
  execFileSync(
    process.execPath,
    [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(outDir, 'tsconfig.json')],
    { stdio: 'inherit', cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
  )
} catch {
  console.error('compile failed; see above')
  process.exit(1)
}

// tsc rewrites types, not import paths.
const Module = require('node:module')
const resolve_ = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith('@shared/')) {
    return resolve_.call(this, join(outDir, 'shared', request.slice('@shared/'.length)), ...rest)
  }
  return resolve_.call(this, request, ...rest)
}

let failures = 0
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`}`
  )
}

const SCRIPT = 'scripts/Game/Character/SCR_CharacterControllerComponent.c'

async function main() {
  const arma = require(join(outDir, 'main', 'arma.js'))
  const pak = require(join(outDir, 'main', 'pak.js'))
  const mcp = require(join(outDir, 'main', 'mcp.js'))
  const store = require(join(outDir, 'main', 'store.js'))
  store.initStore()

  console.log('finding the data:')
  const sources = arma.armaSources()
  const vanilla = sources.find((s) => s.id === 'vanilla')
  check('the base game was found through Steam', Boolean(vanilla), true)
  check('every one of its archives is part of it, not just the first', (vanilla?.paks.length ?? 0) >= 10, true)
  check('mods were found too', sources.some((s) => s.kind === 'mod'), true)
  const rhs = sources.find((s) => s.id.startsWith('RHS-ContentPack01'))
  if (rhs) check('a four-archive mod is one source of four archives', rhs.paks.length, 4)

  console.log('\nnaming a source:')
  check('a partial mod name resolves', arma.resolveSources('StatusQuo').ok, true)
  const ambiguous = arma.resolveSources('RHS')
  check('an ambiguous one is refused, not guessed', ambiguous.ok, false)
  check('and the refusal names the candidates', /RHS-ContentPack01/.test(ambiguous.error ?? ''), true)
  check('an unknown one lists what exists', /Available: vanilla/.test(arma.resolveSources('nope-nothing').error ?? ''), true)

  console.log('\nfinding a class:')
  const cls = arma.findClass('SCR_CharacterControllerComponent')
  const def = cls.hits.find((h) => h.kind === 'class' && h.source === 'vanilla')
  check('the vanilla definition was found', def?.path, SCRIPT)
  // The regression PakCLI had: its scripts are not in the first archive.
  const holder = vanilla.paks.find((p) => pak.indexPak(p).some((e) => e.path === SCRIPT))
  check('it lives in an archive other than the first', Boolean(holder) && holder !== vanilla.paks[0], true)
  check('the definition is listed before any overrides', cls.hits[0]?.kind, 'class')
  check(
    'a longer class sharing the prefix does not match',
    cls.hits.every((h) => /class\s+SCR_CharacterControllerComponent\b(?!Class)/.test(h.declaration)),
    true
  )
  console.log(`    (${cls.hits.length} declarations, ${cls.hits.filter((h) => h.kind === 'modded').length} modded, ${cls.ms} ms)`)

  console.log('\nsearching:')
  const cold = arma.search({ pattern: 'class SCR_BaseGameMode', exts: ['.c'], source: 'vanilla', context: 1 })
  check('a literal search finds it', cold.hits.some((h) => /SCR_BaseGameMode\.c$/.test(h.path)), true)
  check('context lines come back', (cold.hits[0]?.context?.length ?? 0) >= 2, true)
  const warm = arma.search({ pattern: 'class SCR_BaseGameMode', exts: ['.c'], source: 'vanilla' })
  console.log(`    (${cold.filesSearched} scripts; ${cold.ms} ms, then ${warm.ms} ms warm)`)
  check('a second search over the same files is fast', warm.ms < 1000, true)
  const rx = arma.search({ pattern: 'class\\s+SCR_\\w+Component\\b', regex: true, exts: ['.c'], source: 'vanilla' })
  check('regex search works', rx.hits.length > 1, true)
  check('a bad regex is reported', 'error' in arma.search({ pattern: '(', regex: true }), true)
  const capped = arma.search({ pattern: 'class', exts: ['.c'], source: 'vanilla', maxResults: 5 })
  check('results are capped and say so', [capped.hits.length, capped.truncated], [5, true])
  const prefabs = arma.search({ pattern: 'SCR_CharacterControllerComponent', source: 'vanilla', exts: ['.et'], maxResults: 3 })
  check('prefabs are searchable', prefabs.hits.length > 0, true)
  console.log(`    (prefabs: ${prefabs.filesSearched} files, ${prefabs.ms} ms)`)

  console.log('\nreading:')
  const read = arma.readFile(undefined, 'Character/SCR_CharacterControllerComponent.c')
  check('a trailing path is enough', read.path, SCRIPT)
  check('the text is the script', /class SCR_CharacterControllerComponent/.test(read.text ?? ''), true)
  const slice = arma.readFile('vanilla', SCRIPT, 10, 12)
  check('a line range comes back as asked', [slice.from, slice.to, slice.text.split('\n').length], [10, 12, 3])
  check('a misspelt path is not found', 'error' in arma.readFile('vanilla', 'Character/SCR_CharacterControllerComponnt.c'), true)
  const model = arma.listFiles('vanilla', '.xob', 1).files[0]
  check('there is a model to try', Boolean(model), true)
  const binary = arma.readFile('vanilla', model?.path ?? 'x.xob')
  check('a binary file is refused, pointing at extract', /arma_extract/.test(binary.error ?? ''), true)

  console.log('\nextracting:')
  const project = mkdtempSync(join(tmpdir(), 'arma-extract-'))
  const out = arma.extract('vanilla', SCRIPT, join(project, 'x'))
  const written = join(project, 'x', ...SCRIPT.split('/'))
  check('the file was written at its own path', [out.written, existsSync(written)], [1, true])
  check('with the same text read returns', readFileSync(written, 'utf8').split('\n').slice(0, 20).join('\n'),
    arma.readFile('vanilla', SCRIPT, 1, 20).text)
  check('extracting from everything at once is refused', 'error' in arma.extract(undefined, 'x', project), true)
  rmSync(project, { recursive: true, force: true })

  console.log('\nover MCP, as a session sees it:')
  await mcp.startMcpServer()
  const file = require(mcp.writeConfig('p-arma', {}))
  const server = file.mcpServers['deeproject-tasks']
  const rpc = async (method, params) =>
    (
      await (
        await fetch(server.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: server.headers.Authorization },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
        })
      ).json()
    ).result
  const names = (await rpc('tools/list')).tools.map((t) => t.name)
  check('the six arma tools are offered', names.filter((n) => n.startsWith('arma_')).length, 6)
  const viaMcp = await rpc('tools/call', { name: 'arma_find_class', arguments: { name: 'SCR_BaseGameMode' } })
  check('and answer', /SCR_BaseGameMode\.c/.test(viaMcp.content[0].text), true)
  const readMcp = await rpc('tools/call', { name: 'arma_read_file', arguments: { path: 'SCR_BaseGameMode.c', to_line: 5 } })
  check('reading says where the file came from', /^vanilla: scripts\//.test(readMcp.content[0].text), true)
}

app.whenReady().then(async () => {
  const bail = setTimeout(() => {
    console.error('timed out')
    app.exit(1)
  }, 300_000)
  try {
    await main()
  } catch (err) {
    console.error(err)
    failures++
  }
  clearTimeout(bail)
  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
  app.exit(failures === 0 ? 0 : 1)
})
