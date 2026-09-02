/**
 * Runs one real radar read and prints what came back.
 *
 *   node_modules/electron/dist/electron.exe scripts/radar-run.cjs --user-data-dir=<dir>
 *
 * Uses the Reddit credentials and the brief already in that profile, so this is
 * the actual pipeline rather than an imitation of it: fetch, shortlist, hand to
 * a non-interactive Claude, parse, store. The point is to read the output and
 * judge whether the brief is aimed at the right thing — no assertion can do
 * that for you.
 */
const { app } = require('electron')
const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const outDir = join(root, 'node_modules', '.cache', 'radar-run')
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
    files: [join(root, 'src', 'main', 'radar.ts')]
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

app.setName('deeproject')

app.whenReady().then(async () => {
  const store = require(join(outDir, 'main', 'store.js'))
  const { radar } = require(join(outDir, 'main', 'radar.js'))
  store.initStore()

  radar.on('run', (r) => console.log(`  [${r.status}] ${r.note || r.error || ''}`))

  console.log('reading…')
  const started = Date.now()
  const result = await radar.runNow()
  if (!result.ok) {
    console.error('failed:', result.error)
    app.exit(1)
    return
  }

  const digest = radar.list()[0]
  console.log(`\ndone in ${Math.round((Date.now() - started) / 1000)}s`)
  console.log(
    `${digest.candidates} posts read of ${digest.postsConsidered} across ${digest.subreddits.length} subreddits\n`
  )
  console.log(`SUMMARY: ${digest.summary}\n`)

  console.log('WORTH BORROWING')
  for (const [i, s] of digest.signals.entries()) {
    console.log(`\n${i + 1}. ${s.title}`)
    console.log(`   r/${s.subreddit} · ${s.ups} upvotes · ${s.comments} comments`)
    console.log(`   why: ${s.why}`)
    console.log(`   use: ${s.takeaway}`)
    console.log(`   ${s.url}`)
  }

  console.log('\n\nPATTERNS')
  for (const t of digest.trends) {
    console.log(`  ${t.direction.toUpperCase().padEnd(7)} ${t.theme}`)
    console.log(`          ${t.evidence}`)
    if (t.sources?.length) console.log(`          ${t.sources.join('  ')}`)
  }

  console.log('\nWORTH TRYING')
  for (const idea of digest.ideas) {
    console.log(`  - ${idea.idea}`)
    console.log(`    ${idea.rationale}`)
  }

  app.exit(0)
})
