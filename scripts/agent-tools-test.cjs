/**
 * Checks the two tools that reach outside a project, and the gate in front of
 * them.
 *
 *   node_modules/electron/dist/electron.exe scripts/agent-tools-test.cjs --user-data-dir=<dir>
 *
 * Three things are worth proving and none of them can be reasoned about:
 *
 * - the grant really withholds the tools, including from a session that calls
 *   them anyway rather than reading the list;
 * - the Playwright entry a session is handed actually starts and drives a page.
 *   It is launched from the written config exactly as Claude Code would launch
 *   it, and pointed at a local server so the test does not need the internet;
 * - the Win32 input path works, which means the INPUT struct layout is right.
 *   That one is tested by typing into a window this test owns, so a wrong
 *   keystroke cannot land in the person's own app.
 */
const { app, BrowserWindow } = require('electron')
const { execFileSync, spawn } = require('node:child_process')
const { createServer } = require('node:http')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const outDir = join(root, 'node_modules', '.cache', 'agent-tools-test')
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
      join(root, 'src', 'main', 'desktop.ts'),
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A page with one of everything the browser tools need to touch. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Test Page</title>
<main>
  <h1>Bench Page</h1>
  <p>The quick brown fox jumps over the lazy dog.</p>
  <a href="https://example.com/next">Next thing</a>
  <input id="q" name="query" placeholder="Search here">
  <button id="go" onclick="window.__clicked = true">Do the thing</button>
</main>`

function startServer() {
  return new Promise((resolve) => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(PAGE)
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

/**
 * Start a stdio MCP server the way Claude Code does — the command and args from
 * the config, no shell of our own — and speak newline-delimited JSON-RPC to it.
 */
function stdioClient(entry) {
  const child = spawn(entry.command, entry.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const waiting = new Map()
  let buffer = ''
  let nextId = 1
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      const done = waiting.get(msg.id)
      if (done) {
        waiting.delete(msg.id)
        done(msg)
      }
    }
  })
  let stderr = ''
  child.stderr.on('data', (d) => (stderr += d))
  const exited = new Promise((r) => child.on('exit', (code) => r(code)))
  const send = (method, params) => {
    const id = nextId++
    const reply = new Promise((r) => waiting.set(id, r))
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    // An exit before the reply is an answer too, and a clearer one than a hang.
    return Promise.race([
      reply,
      exited.then((code) => ({ error: { message: `server exited (${code}): ${stderr.slice(-400)}` } }))
    ])
  }
  const notify = (method, params) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  const close = () => {
    child.stdin.end()
    // cmd /c leaves npx and node beneath it; take the whole tree down.
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
    } catch {
      // already gone
    }
  }
  return { send, notify, close }
}

const textOf = (result) => (result?.content ?? []).map((c) => c.text ?? '').join('\n')

async function main() {
  const desktop = require(join(outDir, 'main', 'desktop.js'))
  const mcp = require(join(outDir, 'main', 'mcp.js'))
  const store = require(join(outDir, 'main', 'store.js'))
  store.initStore()

  // A window for the keyboard test to type into.
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  })
  await win.loadURL(
    'data:text/html,' +
      encodeURIComponent('<!doctype html><meta charset="utf-8"><input id="t" autofocus style="width:90%;font-size:20px">')
  )
  await sleep(500)

  // ---- the gate ------------------------------------------------------------
  console.log('the grant decides which tools exist:')
  await mcp.startMcpServer()

  const call = async (grantQuery, method, params) => {
    const file = require(mcp.writeConfig('p-test', grantQuery))
    const server = file.mcpServers['deeproject-tasks']
    const res = await fetch(server.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: server.headers.Authorization
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    })
    return (await res.json()).result
  }

  const names = async (grants) => (await call(grants, 'tools/list')).tools.map((t) => t.name)
  const plain = await names({})
  const withBrowser = await names({ browser: true })
  const withBoth = await names({ browser: true, desktop: true })

  check('an ungranted session is offered no desktop tools', plain.some((n) => n.startsWith('desktop_')), false)
  check('and still has its project tools', plain.includes('create_task'), true)
  check('a browser grant does not add desktop tools', withBrowser.some((n) => n.startsWith('desktop_')), false)
  check('a desktop grant adds all eight', withBoth.filter((n) => n.startsWith('desktop_')).length, 8)

  // The browser is a second server in the config rather than tools on ours.
  const servers = (grants) => Object.keys(require(mcp.writeConfig('p-test', grants)).mcpServers)
  check('an ungranted session has no browser server', servers({}), ['deeproject-tasks'])
  check('the triage watcher\'s draft config has none either', servers({ draft: true }), ['deeproject-tasks'])
  check('a browser grant adds Playwright', servers({ browser: true }), ['deeproject-tasks', 'playwright'])
  const entry = require(mcp.writeConfig('p-test', { browser: true })).mcpServers.playwright
  check('pinned, not @latest', entry.args.some((a) => /^@playwright\/mcp@\d/.test(a)), true)
  check('with a throwaway profile', entry.args.includes('--isolated'), true)

  // Not being offered a tool is a courtesy; being refused it is the control.
  const sneak = await call({}, 'tools/call', { name: 'desktop_click', arguments: { x: 1, y: 1 } })
  check('calling one anyway is refused', sneak.isError === true, true)
  check(
    'and says how to enable it',
    /not given desktop control/.test(sneak.content[0].text),
    true
  )

  // ---- the browser ---------------------------------------------------------
  console.log('\nthe Playwright entry starts, and drives a page:')
  const { server, port } = await startServer()
  const url = `http://127.0.0.1:${port}/`

  const pw = stdioClient(entry)
  try {
    const init = await pw.send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'deeproject-test', version: '0' }
    })
    check('it answered the handshake', Boolean(init.result?.serverInfo), true)
    if (!init.result) console.log('   ', init.error?.message)
    pw.notify('notifications/initialized', {})

    const listed = ((await pw.send('tools/list', {})).result?.tools ?? []).map((t) => t.name)
    for (const tool of ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type'])
      check(`it offers ${tool}`, listed.includes(tool), true)

    const nav = await pw.send('tools/call', { name: 'browser_navigate', arguments: { url } })
    check('it opened the local page', /Bench Page|Test Page/.test(textOf(nav.result)), true)

    // The snapshot is how a model finds things: each element carries a ref.
    const snap = textOf((await pw.send('tools/call', { name: 'browser_snapshot', arguments: {} })).result)
    check('the snapshot has the text', /quick brown fox/.test(snap), true)
    const ref = (label) => {
      const line = snap.split('\n').find((l) => l.includes(label) && /\[ref=/.test(l))
      return line?.match(/\[ref=([^\]]+)\]/)?.[1]
    }
    const field = ref('Search here')
    const button = ref('Do the thing')
    check('the field has a ref', Boolean(field), true)
    check('so does the button', Boolean(button), true)

    await pw.send('tools/call', {
      name: 'browser_type',
      arguments: { element: 'search field', target: field, text: 'hello radar' }
    })
    await pw.send('tools/call', { name: 'browser_click', arguments: { element: 'the button', target: button } })
    const state = await pw.send('tools/call', {
      name: 'browser_evaluate',
      arguments: { function: '() => [document.getElementById("q").value, window.__clicked === true]' }
    })
    check('typing and clicking really landed', /hello radar[\s\S]*true/.test(textOf(state.result)), true)
  } finally {
    pw.close()
    server.close()
  }

  // ---- the desktop ---------------------------------------------------------
  console.log('\ndesktop control refuses until it is armed:')
  check('typing is refused while disarmed', desktop.desktopType('x').ok, false)
  check('so is clicking', desktop.desktopClick(0, 0, 'left', false).ok, false)
  check('and the screen is not readable', (await desktop.desktopShot()).ok, false)

  console.log('\nonce armed, the input path works:')
  desktop.armDesktop(true)
  check('the FFI loaded, so the INPUT struct is the right size', desktop.desktopUnavailableReason(), null)

  const size = desktop.screenSize()
  check('the screen has a sane size', size.width > 200 && size.height > 200, true)

  const screen = await desktop.desktopShot()
  check('a screenshot came back', (screen.png?.length ?? 0) > 5000, true)
  check('and it is a PNG', screen.png?.subarray(1, 4).toString('ascii'), 'PNG')

  const windows = desktop.desktopWindows()
  check('windows are listed', windows.length > 0, true)

  // Typing goes into a field in this test's own window, so a wrong keystroke
  // cannot reach anything of the person's. Unicode is in the sample because
  // the whole reason for SendInput over keybd_event is layout independence.
  //
  // SendInput delivers to whatever holds the keyboard, so the window has to be
  // genuinely in front first — win.focus() does not take foreground on Windows.
  // desktopFocus is the app's own route for that, which puts desktop_focus
  // under test here as a precondition of everything below it.
  const raw = win.getNativeWindowHandle()
  const hwnd = raw.length >= 8 ? Number(raw.readBigUInt64LE(0)) : raw.readUInt32LE(0)
  const focused = desktop.desktopFocus(hwnd)
  check('focusing a window by handle', focused.ok, true)
  // Without this, a failure below reads as "typing is broken" when the real
  // story is that the keystrokes went somewhere else entirely.
  check('and that window really is the foreground one', desktop.foregroundWindow(), hwnd)

  const field = async () => win.webContents.executeJavaScript('document.getElementById("t").value')
  const caret = async () =>
    win.webContents.executeJavaScript(
      'document.getElementById("t").focus(), document.activeElement.id'
    )
  check('the caret is in the field', await caret(), 't')

  const sample = 'radar 42 café'
  desktop.desktopType(sample)
  await sleep(900)
  check('the typed text arrived intact', await field(), sample)

  // Seeded from the page rather than reusing what was typed, so that an empty
  // field afterwards is evidence the chord landed rather than a leftover of the
  // check above failing.
  await win.webContents.executeJavaScript('document.getElementById("t").value = "seed text"')
  await caret()
  desktop.desktopKey('ctrl+a')
  await sleep(200)
  desktop.desktopKey('backspace')
  await sleep(500)
  check('a chord reached the field too, clearing the seeded text', await field(), '')

  desktop.armDesktop(false)
  check('disarming closes it again', desktop.desktopType('x').ok, false)

  win.destroy()
}

app.whenReady().then(async () => {
  const bail = setTimeout(() => {
    console.error('timed out')
    app.exit(1)
  }, 180_000)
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
