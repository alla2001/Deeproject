import { Socket } from 'node:net'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { app } from 'electron'
import { BRIDGE_FILES, BRIDGE_GUID, BRIDGE_ID } from './workbenchBridge'

/**
 * A running Arma Reforger Workbench, driven from a session.
 *
 * Workbench listens on loopback for its "Net API" — the same door Enfusion
 * Blender Tools uses. Some functions are built in (validate and reload scripts,
 * register resources); the rest come from the ClaudeBridge addon, whose Enforce
 * classes each become one more function. The bridge only exists inside
 * Workbench when the open project depends on it, which is what
 * workbench_attach_bridge arranges.
 *
 * Nothing here knows about any particular mod: a session names files and
 * prefabs, and the log is read back so the answer carries Workbench's own
 * errors rather than a guess.
 */

const PORT = 5775
const PROTOCOL_VERSION = 1

// ---- where things are -------------------------------------------------------

function workbenchRoot(): string {
  return join(app.getPath('documents'), 'My Games', 'ArmaReforgerWorkbench')
}

function addonsDir(): string {
  return join(workbenchRoot(), 'addons')
}

/** The console log of the newest Workbench run, or null before the first one. */
function currentLog(): string | null {
  const dir = join(workbenchRoot(), 'logs')
  if (!existsSync(dir)) return null
  const runs = readdirSync(dir)
    .filter((d) => d.startsWith('logs_'))
    .map((d) => join(dir, d))
    .filter((d) => existsSync(join(d, 'console.log')))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return runs.length ? join(runs[0], 'console.log') : null
}

// ---- the wire ---------------------------------------------------------------

function packInt(value: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(value >>> 0)
  return b
}

function packString(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8')
  return Buffer.concat([packInt(bytes.length), bytes])
}

export interface WbReply {
  ok: boolean
  /** Workbench's own error code ("Ok", "Undefined API func", ...), or why it could not be reached. */
  code: string
  data: Record<string, unknown>
}

/**
 * One request, one connection: that is the protocol. The reply is two
 * length-prefixed strings, an error code and a JSON payload.
 */
export function wbCall(func: string, params: Record<string, unknown> = {}, timeoutMs = 120_000): Promise<WbReply> {
  return new Promise((resolve) => {
    const socket = new Socket()
    const chunks: Buffer[] = []
    let settled = false
    const finish = (reply: WbReply): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(reply)
    }

    socket.setTimeout(timeoutMs, () => finish({ ok: false, code: 'Timed out waiting for Workbench', data: {} }))
    socket.on('error', (e) =>
      finish({ ok: false, code: `Workbench is not reachable on port ${PORT} (${e.message}). Open Workbench with the Net API enabled.`, data: {} })
    )
    socket.on('data', (d) => chunks.push(d))
    socket.on('end', () => {
      const all = Buffer.concat(chunks)
      const strings: string[] = []
      let at = 0
      while (at + 4 <= all.length && strings.length < 2) {
        const len = all.readInt32LE(at)
        at += 4
        strings.push(all.subarray(at, at + Math.max(0, len)).toString('utf8'))
        at += Math.max(0, len)
      }
      const [code = 'No reply', body = ''] = strings
      let data: Record<string, unknown> = {}
      try {
        data = body ? (JSON.parse(body) as Record<string, unknown>) : {}
      } catch {
        data = { raw: body }
      }
      finish({ ok: code === 'Ok', code, data })
    })

    socket.connect(PORT, '127.0.0.1', () => {
      socket.write(
        Buffer.concat([
          packInt(PROTOCOL_VERSION),
          packString('Deeproject'),
          packString('JsonRPC'),
          packString(JSON.stringify({ ...params, APIFunc: func }))
        ])
      )
    })
  })
}

// ---- the log ----------------------------------------------------------------

interface LogCursor {
  file: string | null
  size: number
}

function logCursor(): LogCursor {
  const file = currentLog()
  return { file, size: file && existsSync(file) ? statSync(file).size : 0 }
}

/** Log lines written since the cursor (same run only). */
function logSince(cursor: LogCursor): string[] {
  const file = currentLog()
  if (!file || !existsSync(file)) return []
  const start = file === cursor.file ? cursor.size : 0
  const text = readFileSync(file).subarray(start).toString('utf8')
  return text.split(/\r?\n/).filter((l) => l.trim())
}

/** Errors and warnings only, each distinct message once, with how often it repeated. */
function problems(lines: string[], filter?: string): string[] {
  const counts = new Map<string, number>()
  for (const line of lines) {
    if (!/\((E|W|F)\)/.test(line)) continue
    if (/ResourceViewerPresets|is obsolete/.test(line)) continue
    if (filter && !line.toLowerCase().includes(filter.toLowerCase())) continue
    // Drop the timestamp so repeats collapse.
    const key = line.replace(/^\d\d:\d\d:\d\d\.\d+\s*/, '').trim()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].map(([line, n]) => (n > 1 ? `${line}   (x${n})` : line))
}

// ---- the bridge -------------------------------------------------------------

/** Writes (or refreshes) the ClaudeBridge addon in Workbench's addons folder. */
function installBridge(): string {
  const root = join(addonsDir(), BRIDGE_ID)
  for (const [rel, content] of Object.entries(BRIDGE_FILES)) {
    const path = join(root, rel)
    mkdirSync(join(path, '..'), { recursive: true })
    if (!existsSync(path) || readFileSync(path, 'utf8') !== content) writeFileSync(path, content)
  }
  return root
}

/** The addon.gproj a project path points at: the file itself, or one in that folder. */
function findGproj(path: string): string | null {
  if (path.toLowerCase().endsWith('.gproj')) return existsSync(path) ? path : null
  if (!existsSync(path)) return null
  const hit = readdirSync(path).find((f) => f.toLowerCase().endsWith('.gproj'))
  return hit ? join(path, hit) : null
}

/** Adds the bridge to a project's Dependencies block, keeping the file otherwise untouched. */
function addDependency(gprojPath: string): 'added' | 'present' | 'no-dependencies-block' {
  const text = readFileSync(gprojPath, 'utf8')
  if (text.includes(`"${BRIDGE_GUID}"`)) return 'present'
  const match = /(\n(\s*)Dependencies\s*\{\s*\n)/.exec(text)
  if (!match) return 'no-dependencies-block'
  const indent = `${match[2]} `
  const updated = text.replace(match[1], `${match[1]}${indent}"${BRIDGE_GUID}"\n`)
  writeFileSync(gprojPath, updated)
  return 'added'
}

// ---- tools ------------------------------------------------------------------

const PATH_HELP = 'A registered resource: "{GUID}path", a path relative to the addon, or an absolute path.'

export const WORKBENCH_TOOLS = [
  {
    name: 'workbench_status',
    description:
      'Is Arma Reforger Workbench running, did its scripts compile, and — when the ClaudeBridge addon is loaded — which project and world are open and whether it is in edit or play mode. Call this first; every other workbench_ tool needs Workbench open.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'workbench_attach_bridge',
    description:
      "Install (or update) the ClaudeBridge addon and add it as a dependency of this Arma project, so the bridge tools (check, spawn, play, camera) exist inside Workbench. Workbench has to reload the project afterwards (reopen it) for the dependency to take effect. The bridge is Workbench-only script and never ships in a mod's content.",
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: "The mod's addon.gproj or its folder. Defaults to this session's project folder." }
      }
    }
  },
  {
    name: 'workbench_validate_scripts',
    description:
      'Compile every script of the open project in Workbench and return the errors (file, line, message) and warnings. Use after every script change instead of asking the user for the error list.',
    inputSchema: {
      type: 'object',
      properties: {
        configuration: { type: 'string', description: 'WORKBENCH (default), PC, HEADLESS, ...' },
        only: { type: 'string', description: 'Keep only warnings whose file or addon contains this, e.g. your class prefix. Errors are always all returned.' }
      }
    }
  },
  {
    name: 'workbench_reload_scripts',
    description:
      'Recompile and reload scripts in the running Workbench (what "Reload Scripts" does), then return new script errors from the log. WARNING: with a world open, the diagnostic Workbench build can stop on a modal "Resources are leaking!" assertion that only the user can dismiss. Prefer workbench_validate_scripts to check code; reload only with no world open, or ask the user to restart Workbench.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'workbench_register',
    description:
      "Import files into Workbench's resource database: FBX becomes .xob, TXA becomes .anm, PNG becomes .edds, and text resources (prefabs, graphs, configs) become known by GUID. Pre-written .meta files are kept. Returns per file whether Workbench accepted it — 0 means it did not, which silently breaks everything that references it — plus any errors it logged while building.",
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Absolute paths, or relative to the project folder.' }
      },
      required: ['paths']
    }
  },
  {
    name: 'workbench_check',
    description:
      "Load a resource in Workbench — a prefab, animation graph, model, config — and return whether it is valid plus every error and warning Workbench logged while loading it. The safe way to test a prefab: nothing is placed in a world and no thumbnail is rendered. Needs the bridge (workbench_attach_bridge).",
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: PATH_HELP } },
      required: ['path']
    }
  },
  {
    name: 'workbench_errors',
    description:
      "Errors and warnings from Workbench's current log, each distinct message once with a repeat count, newest last. Use to see what went wrong after anything the user did in Workbench.",
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Only lines containing this, e.g. a prefab or class name.' },
        last: { type: 'number', description: 'How many distinct problems to return, newest last. Default 40.' }
      }
    }
  },
  {
    name: 'workbench_open_world',
    description: 'Open a world (.ent) in the World Editor. Needs the bridge.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'e.g. "worlds/MP/MpTest/MpTest.ent" or a mod world.' } },
      required: ['path']
    }
  },
  {
    name: 'workbench_spawn',
    description:
      'Place a prefab in the open world (edit mode) where the editor camera looks, or at x/y/z (snapped up to the terrain). The entity is named CB_<n> so workbench_cleanup can remove it. Returns what Workbench logged while creating it. Needs the bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        prefab: { type: 'string', description: PATH_HELP },
        x: { type: 'number' },
        y: { type: 'number' },
        z: { type: 'number' },
        yaw: { type: 'number', description: 'Degrees.' }
      },
      required: ['prefab']
    }
  },
  {
    name: 'workbench_cleanup',
    description: 'Delete every entity workbench_spawn placed (edit mode). Needs the bridge.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'workbench_camera',
    description: 'Point the World Editor camera from one position at another, e.g. before taking a desktop screenshot. Needs the bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
        target_x: { type: 'number' }, target_y: { type: 'number' }, target_z: { type: 'number' }
      },
      required: ['x', 'y', 'z', 'target_x', 'target_y', 'target_z']
    }
  },
  {
    name: 'workbench_play',
    description: 'Start play mode in the World Editor. Follow with workbench_errors to see what the scenario logged. Needs the bridge.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'workbench_stop',
    description: 'Leave play mode in the World Editor. Needs the bridge.',
    inputSchema: { type: 'object', properties: {} }
  }
]

export const WORKBENCH_TOOL_NAMES = new Set(WORKBENCH_TOOLS.map((t) => t.name))

type Result = Record<string, unknown>
type Text = (payload: unknown, isError?: boolean) => Result

const BRIDGE_MISSING =
  'The ClaudeBridge addon is not loaded in Workbench. Run workbench_attach_bridge for this project, then reopen the project in Workbench.'

/** A bridge call, its reply and whatever Workbench logged meanwhile. */
async function bridge(func: string, params: Record<string, unknown>, text: Text, filter?: string): Promise<Result> {
  const cursor = logCursor()
  const reply = await wbCall(func, params)
  const logged = problems(logSince(cursor), filter)
  if (reply.code === 'Undefined API func') return text(BRIDGE_MISSING, true)
  if (!reply.code.startsWith('Ok')) return text(reply.code, true)
  const ok = reply.data.ok === true
  return text(
    {
      ok,
      message: reply.data.message,
      detail: reply.data.detail || undefined,
      logged: logged.length ? logged : 'nothing'
    },
    !ok
  )
}

function resolvePath(path: string, projectDir?: string): string {
  if (path.startsWith('{') || isAbsolute(path) || !projectDir) return path
  return join(projectDir, path)
}

/** Workbench wants resource paths relative to their addon, forward slashes. */
function toResourcePath(path: string, projectDir?: string): string {
  if (path.startsWith('{')) return path
  const abs = resolvePath(path, projectDir)
  if (isAbsolute(abs) && projectDir && !relative(projectDir, abs).startsWith('..')) {
    return relative(projectDir, abs).replace(/\\/g, '/')
  }
  return path.replace(/\\/g, '/')
}

export async function callWorkbenchTool(
  name: string,
  args: Record<string, unknown>,
  projectDir: string | undefined,
  text: Text
): Promise<Result> {
  const str = (k: string): string => (typeof args[k] === 'string' ? (args[k] as string) : '')
  const num = (k: string): number => (typeof args[k] === 'number' ? (args[k] as number) : 0)

  switch (name) {
    case 'workbench_status': {
      const running = await wbCall('IsWorkbenchRunning')
      if (!running.code.startsWith('Ok')) return text(running.code, true)
      const info = await wbCall('Bridge_Info')
      return text({
        running: running.data.IsRunning,
        scriptsCompiled: running.data.ScriptsCompiled,
        bridge: info.code === 'Undefined API func' ? 'not loaded — run workbench_attach_bridge' : info.data.detail ?? info.code,
        log: currentLog()
      })
    }

    case 'workbench_attach_bridge': {
      const target = str('project') ? resolvePath(str('project'), projectDir) : projectDir
      if (!target) return text('No project given and this session has no project folder.', true)
      const gproj = findGproj(target)
      if (!gproj) return text(`No .gproj found at ${target}.`, true)
      const installedAt = installBridge()
      const result = addDependency(gproj)
      if (result === 'no-dependencies-block') {
        return text(`Installed the bridge at ${installedAt}, but ${gproj} has no Dependencies block to add it to.`, true)
      }
      return text({
        bridge: installedAt,
        project: gproj,
        dependency: result,
        next:
          result === 'added'
            ? 'Reopen the project in Workbench (or restart it) so the dependency loads, then call workbench_status.'
            : 'Already attached. If workbench_status says the bridge is not loaded, reopen the project in Workbench.'
      })
    }

    case 'workbench_validate_scripts': {
      const reply = await wbCall('ValidateScripts', { Configuration: str('configuration') || 'WORKBENCH' }, 300_000)
      if (!reply.code.startsWith('Ok')) return text(reply.code, true)
      const errors = (reply.data.Errors as unknown[]) ?? []
      let warnings = (reply.data.Warnings as Array<Record<string, unknown>>) ?? []
      const only = str('only').toLowerCase()
      if (only) {
        warnings = warnings.filter((w) =>
          `${w.file ?? ''} ${w.addon ?? ''}`.toLowerCase().includes(only)
        )
      }
      return text({ success: reply.data.Success, errors, warnings }, reply.data.Success === false)
    }

    case 'workbench_reload_scripts': {
      const cursor = logCursor()
      const reply = await wbCall('ReloadScripts', {}, 300_000)
      const logged = problems(logSince(cursor)).filter((l) => l.includes('SCRIPT'))
      return text({ result: reply.code, scriptProblems: logged.length ? logged : 'none' }, !reply.code.startsWith('Ok'))
    }

    case 'workbench_register': {
      const paths = Array.isArray(args.paths) ? (args.paths as unknown[]).map(String) : []
      if (!paths.length) return text('No paths given.', true)
      const cursor = logCursor()
      const results: Record<string, string> = {}
      for (const p of paths) {
        const abs = resolvePath(p, projectDir).replace(/\\/g, '/')
        if (!existsSync(abs)) {
          results[p] = 'missing on disk'
          continue
        }
        // One file per call: a batch reports a single flag for all of them.
        const reply = await wbCall('RegisterResource', { path: [abs] }, 600_000)
        results[p] = !reply.code.startsWith('Ok')
          ? reply.code
          : reply.data.Output === 1 || reply.data.Output === true
            ? 'registered'
            : 'NOT registered (Workbench returned 0: is the file inside a loaded addon?)'
      }
      const logged = problems(logSince(cursor))
      return text({ results, logged: logged.length ? logged : 'nothing' })
    }

    case 'workbench_check':
      return bridge('Bridge_CheckResource', { path: toResourcePath(str('path'), projectDir) }, text)

    case 'workbench_errors': {
      const file = currentLog()
      if (!file) return text('No Workbench log found yet.', true)
      const all = problems(readFileSync(file, 'utf8').split(/\r?\n/), str('filter') || undefined)
      const last = num('last') || 40
      return text({ log: file, total: all.length, problems: all.slice(-last) })
    }

    case 'workbench_open_world':
      return bridge('Bridge_OpenWorld', { path: str('path') }, text)

    case 'workbench_spawn': {
      const hasPosition = ['x', 'y', 'z'].some((k) => typeof args[k] === 'number')
      return bridge(
        'Bridge_Spawn',
        {
          prefab: toResourcePath(str('prefab'), projectDir),
          x: num('x'),
          y: num('y'),
          z: num('z'),
          yaw: num('yaw'),
          atViewCenter: !hasPosition
        },
        text
      )
    }

    case 'workbench_cleanup':
      return bridge('Bridge_Cleanup', {}, text)

    case 'workbench_camera':
      return bridge(
        'Bridge_Camera',
        { x: num('x'), y: num('y'), z: num('z'), targetX: num('target_x'), targetY: num('target_y'), targetZ: num('target_z') },
        text
      )

    case 'workbench_play':
      return bridge('Bridge_Play', {}, text)

    case 'workbench_stop':
      return bridge('Bridge_Stop', {}, text)
  }

  return text(`Unknown workbench tool ${name}.`, true)
}
