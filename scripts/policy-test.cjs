/*
  Tests for the studio policy: npm run test:policy
  Runs the real launch code against real shells, with a stand-in `claude` that
  only prints the arguments it was given.
*/
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const esbuild = require('esbuild')
const nodePty = require('@lydell/node-pty')

const root = path.resolve(__dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'deeproject policy-'))
after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }))

// Electron is not running here; the only thing asked of it is where files go.
// Of the tool server, only the "is this Claude" check is wanted.
const load = Module._load
Module._load = function (name, ...rest) {
  if (name === 'electron') return { app: { getPath: () => temp } }
  if (name === './mcp') return { isClaudeCommand: (c) => /^\s*claude(\s|$)/.test(c) }
  return load.call(this, name, ...rest)
}
const outfile = path.join(temp, 'policy.cjs')
esbuild.buildSync({
  stdin: {
    contents: `
      export * from './src/main/studioPolicy'
      export * from './src/main/shells'`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  alias: { '@shared': path.join(root, 'src/shared') },
  external: ['electron', '*/mcp']
})
const policy = require(outfile)

/** What the hooks for one event would hand Claude. */
function delivered(plugin, event) {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8'))
  return hooks[event][0].hooks.map((h) => {
    const run = spawnSync(h.command, h.args, { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    const out = JSON.parse(run.stdout).hookSpecificOutput
    assert.equal(out.hookEventName, event)
    assert.ok(out.additionalContext.length <= 10000)
    return out.additionalContext
  })
}

test('no policy leaves commands alone', () => {
  assert.equal(policy.withStudioPolicy('claude --resume'), 'claude --resume')
})

test('the hooks deliver the whole text, however long, in any language', () => {
  const text = '# Policy\n\n' + 'Développeurs décident — 人間 “first” & <b> 100%\n'.repeat(700)
  policy.savePolicy(text)
  for (const event of ['SessionStart', 'SubagentStart']) {
    const parts = delivered(policy.policyPlugin(), event)
    assert.ok(parts.length > 1)
    assert.ok(parts.join('').endsWith(text.trim()))
  }
})

test('only Claude commands get it, right after the program name', () => {
  policy.savePolicy('Be kind.')
  const flag = `--plugin-dir "${policy.policyPlugin()}"`
  assert.equal(
    policy.withStudioPolicy('claude --resume abc --settings "x.json"'),
    `claude ${flag} --resume abc --settings "x.json"`
  )
  assert.equal(policy.withStudioPolicy('npm run dev'), 'npm run dev')
})

const bin = path.join(temp, 'bin')
fs.mkdirSync(bin)
fs.writeFileSync(path.join(bin, 'show.cjs'), `console.log('ARGS' + JSON.stringify(process.argv.slice(2)) + 'END')`)
fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "%~dp0show.cjs" %*\r\n`)
fs.writeFileSync(
  path.join(bin, 'claude'),
  `#!/bin/sh\nexec "${process.execPath.replace(/\\/g, '/')}" "${bin.replace(/\\/g, '/')}/show.cjs" "$@"\n`
)

for (const id of ['cmd', 'powershell', 'git-bash']) {
  const shell = policy.detectShells().find((s) => s.id === id)
  for (const command of ['claude --started', null]) {
    test(`${id}: ${command ? 'the tab command and one typed after it' : 'typed in a plain tab'}`, { skip: !shell, timeout: 45000 }, async () => {
      policy.savePolicy('Be kind.')
      const plugin = policy.policyPlugin()
      const line = policy.withStudioPolicy('claude', plugin)
      const env = { ...process.env, ...policy.shellEnv(shell, line) }
      const key = Object.keys(env).find((k) => k.toLowerCase() === 'path')
      env[key] = `${bin};${env[key]}`
      const p = nodePty.spawn(
        shell.exe,
        policy.buildArgs(shell, command && policy.withStudioPolicy(command, plugin), line),
        { cols: 1000, rows: 40, cwd: temp, env, useConpty: true }
      )
      const closed = new Promise((resolve) => p.onExit(resolve))
      const seen = []
      try {
        await new Promise((resolve, reject) => {
          let out = ''
          p.onData((d) => {
            out += d
            const found = [...out.matchAll(/ARGS(\[.*?\])END/g)].map((m) => JSON.parse(m[1]))
            seen.splice(0, seen.length, ...found)
            if (found.some((a) => a.includes('--typed'))) resolve()
          })
          void closed.then(() => reject(new Error('the shell closed early: ' + out)))
          p.write('claude --typed "two words"\r')
        })
      } finally {
        p.kill()
        // It holds its folder until it is gone, and the folder is deleted at the end.
        await closed
      }
      const typed = seen.find((a) => a.includes('--typed'))
      assert.deepEqual(typed, ['--plugin-dir', plugin, '--typed', 'two words'])
      if (command) {
        const started = seen.find((a) => a.includes('--started'))
        assert.equal(started[started.indexOf('--plugin-dir') + 1], plugin)
      }
    })
  }
}

test('clearing the policy turns it off', () => {
  policy.savePolicy('')
  assert.equal(policy.policyPlugin(), null)
})
