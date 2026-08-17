/**
 * Checks image generation end to end: token, request, polling, and the file
 * actually landing on disk.
 *
 *   set REPLICATE_KEY=...
 *   node_modules/electron/dist/electron.exe scripts/replicate-test.cjs --user-data-dir=<dir>
 *
 * The key comes from the environment, never from a file in the repo. It really
 * does generate an image, because the shapes Replicate returns are the whole
 * risk here and a mock would only test the mock. The default model is one
 * Replicate runs itself, so the test needs no OpenAI key; pass a model name as
 * the first argument to try another.
 */
const { app } = require('electron')
const { execFileSync } = require('node:child_process')
const { existsSync, mkdirSync, statSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const outDir = join(root, 'node_modules', '.cache', 'replicate-test')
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
    files: [join(root, 'src', 'main', 'replicate.ts')]
  })
)
try {
  execFileSync(
    process.execPath,
    [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(outDir, 'tsconfig.json')],
    { stdio: 'inherit', cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
  )
} catch {
  console.error('compile failed; see the errors above')
  process.exit(1)
}

let failures = 0
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : ` (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`}`
  )
}

async function main() {
  const replicate = require(join(outDir, 'main', 'replicate.js'))

  const key = process.env.REPLICATE_KEY
  if (!key) {
    console.error('set REPLICATE_KEY in the environment first')
    failures++
    return
  }

  console.log('the token:')
  replicate.setReplicateKey(key)
  check('is saved', replicate.hasReplicateKey(), true)
  const account = await replicate.verifyReplicateKey()
  check('is accepted by Replicate', account.ok, true)
  if (account.ok) console.log(`    signed in as ${account.user}`)

  console.log('\nrefusals happen before any request is made:')
  const badModel = await replicate.generateImage({
    prompt: 'x',
    model: 'not-a-model',
    outDir,
    baseName: 'x'
  })
  check('a malformed model name is rejected', badModel.ok, false)

  const noPrompt = await replicate.generateImage({ prompt: '   ', outDir, baseName: 'x' })
  check('an empty prompt is rejected', noPrompt.ok, false)

  // Whether a second key is needed is a property of the model, not of the owner
  // in its name: these two sit side by side under openai/ and differ.
  replicate.setOpenAiKey(null)
  check(
    'the default model is hosted, so it needs no OpenAI key',
    await replicate.modelNeedsOpenAiKey(replicate.DEFAULT_IMAGE_MODEL),
    false
  )
  check(
    'gpt-image-1 beside it is only proxied, so it does',
    await replicate.modelNeedsOpenAiKey('openai/gpt-image-1'),
    true
  )

  const proxied = await replicate.generateImage({
    prompt: 'a cat',
    model: 'openai/gpt-image-1',
    outDir,
    baseName: 'x'
  })
  check('a proxied model refuses without one', proxied.ok, false)
  check('and says how to fix it', /needs an OpenAI API key/.test(proxied.error ?? ''), true)

  console.log('\ngenerating for real:')
  const model = process.argv.find((a) => a.includes('/')) ?? 'black-forest-labs/flux-schnell'
  console.log(`    model: ${model}`)
  const started = Date.now()
  const result = await replicate.generateImage({
    prompt: 'a flat-shaded icon of a yellow rubber duck on a plain background, game UI style',
    model,
    input: { num_outputs: 1, output_format: 'png' },
    outDir: join(outDir, 'images'),
    baseName: 'duck'
  })
  if (!result.ok) console.log('    error:', result.error)
  check('it succeeded', result.ok, true)
  if (result.ok) {
    console.log(`    took ${Math.round((Date.now() - started) / 1000)}s`)
    check('one file came back', result.files.length, 1)
    const file = result.files[0]
    check('the file exists', existsSync(file), true)
    // A truncated download is the failure that looks like success.
    const size = existsSync(file) ? statSync(file).size : 0
    check('and holds a real image', size > 10_000, true)
    console.log(`    ${file} (${Math.round(size / 1024)} KB)`)
  }

  replicate.setReplicateKey(null)
  check('the token can be removed again', replicate.hasReplicateKey(), false)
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
