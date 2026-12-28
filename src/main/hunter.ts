import { app } from 'electron'
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AnalyticsDay, HunterState, HunterStatus } from '@shared/types'
import { loadState } from './store'

/*
  Runs Game Hunter, the Python program in /game-hunter that finds growing Roblox
  and Steam games and tracks your own. It gets a private Python environment the
  first time it is opened. Its code ships with the app and is never written to;
  its databases and settings live in the app's data folder.
*/

export interface HunterGame {
  name?: string
  title?: string
  place?: number | string
  daily?: Record<string, Omit<AnalyticsDay, 'date'>>
}

function run(file: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, cwd, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || stdout || err.message).trim().split('\n').slice(-3).join(' '))) : resolve(stdout.trim())
    )
  })
}

async function answering(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}api/cats`, { signal: AbortSignal.timeout(2000) })).ok
  } catch {
    return false
  }
}

class Hunter extends EventEmitter {
  private status: HunterStatus = 'stopped'
  private message: string | null = null
  private external = false
  private dashboard: ChildProcess | null = null
  private scanner: ChildProcess | null = null
  private starting: Promise<HunterState> | null = null
  private cache: { file: string; mtime: number; games: Record<string, HunterGame> } | null = null

  private code(): string {
    return app.isPackaged ? join(process.resourcesPath, 'game-hunter') : join(app.getAppPath(), 'game-hunter')
  }

  private home(): string {
    return join(app.getPath('userData'), 'game-hunter')
  }

  private url(): string {
    const own = join(this.home(), 'config.yaml')
    const config = readFileSync(existsSync(own) ? own : join(this.code(), 'config.yaml'), 'utf8')
    return `http://127.0.0.1:${config.match(/^dashboard_port:\s*(\d+)/m)?.[1] ?? 8765}/`
  }

  /** The current state, after noticing a copy that was started elsewhere. */
  async look(): Promise<HunterState> {
    if ((this.status === 'stopped' || this.status === 'error') && (await answering(this.url()))) {
      this.external = true
      return this.set('running')
    }
    if (this.external && !(await answering(this.url()))) {
      this.external = false
      return this.set('stopped')
    }
    return this.state()
  }

  /** The standalone copy, if one sits among the projects' folders. */
  private original(): string | null {
    const parents = new Set(loadState().projects.map((p) => dirname(p.path)))
    const candidates = [...loadState().projects.map((p) => p.path), ...[...parents].map((p) => join(p, 'Game Hunter'))]
    return candidates.find((p) => existsSync(join(p, 'radar', 'scanner.py')) && existsSync(join(p, 'data', 'radar.db'))) ?? null
  }

  state(): HunterState {
    const imported = existsSync(join(this.home(), 'data', 'radar.db'))
    return {
      status: this.status,
      message: this.message,
      url: this.status === 'running' ? this.url() : null,
      scanning: this.scanner !== null || this.external,
      external: this.external,
      importFrom: imported ? null : this.original()
    }
  }

  private set(status: HunterStatus, message: string | null = null): HunterState {
    this.status = status
    this.message = message
    const state = this.state()
    this.emit('state', state)
    return state
  }

  start(): Promise<HunterState> {
    if (this.status === 'running') return Promise.resolve(this.state())
    this.starting ??= this.begin()
      .catch((err) => {
        this.stop()
        return this.set('error', err instanceof Error ? err.message : String(err))
      })
      .finally(() => (this.starting = null))
    return this.starting
  }

  private async begin(): Promise<HunterState> {
    this.set('starting', 'Starting Game Hunter…')
    // The standalone version may already be up; a second would fight over it.
    this.external = await answering(this.url())
    if (this.external) return this.set('running')

    const python = await this.environment()
    this.set('starting', 'Starting Game Hunter…')
    this.scanner = this.launch(python, 'radar.scanner', () => (this.scanner = null))
    const dashboard = this.launch(python, 'radar.dashboard', () => (this.dashboard = null))
    this.dashboard = dashboard
    let errors = ''
    dashboard.stderr?.on('data', (chunk: Buffer) => (errors = (errors + chunk).slice(-2000)))
    // It says nothing when it is ready, so ask until it answers or exits.
    while (this.dashboard === dashboard) {
      if (await answering(this.url())) return this.set('running')
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw new Error(errors.trim().split('\n').pop() || 'Game Hunter stopped while starting.')
  }

  private launch(python: string, module: string, onExit: () => void): ChildProcess {
    const child = spawn(python, ['-m', module], {
      cwd: this.code(),
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, GAME_HUNTER_HOME: this.home(), PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' }
    })
    child.on('error', (err) => console.error(`[hunter] ${module}`, err))
    child.stderr?.resume()
    child.on('exit', () => {
      onExit()
      if (this.status !== 'running') return
      if (this.dashboard) this.set('running', 'The scanner has stopped. Restart Game Hunter to resume it.')
      else this.set('error', 'Game Hunter stopped unexpectedly.')
    })
    return child
  }

  /** A Python of its own, made once and refreshed when what it needs changes. */
  private async environment(): Promise<string> {
    const home = this.home()
    const venv = join(home, '.venv')
    const python = join(venv, 'Scripts', 'python.exe')
    const requirements = join(this.code(), 'requirements.txt')
    const wanted = createHash('sha256').update(readFileSync(requirements)).digest('hex')
    const marker = join(venv, 'installed')
    mkdirSync(join(home, 'data'), { recursive: true })
    if (existsSync(python) && existsSync(marker) && readFileSync(marker, 'utf8') === wanted) return python

    this.set('installing', 'Setting up Game Hunter. This happens once and takes about a minute.')
    let found: string[] | null = null
    for (const [file, ...args] of [['py', '-3'], ['python'], ['python3']]) {
      try {
        await run(file, [...args, '-c', 'import sys; assert sys.version_info >= (3, 10)'])
        found = [file, ...args]
        break
      } catch {
        // Not this one.
      }
    }
    if (!found) throw new Error('Game Hunter needs Python 3.10 or newer. Install it from python.org, then try again.')
    await run(found[0], [...found.slice(1), '-m', 'venv', venv])
    await run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', requirements])
    writeFileSync(marker, wanted)
    return python
  }

  stop(): HunterState {
    const children = [this.dashboard, this.scanner]
    this.dashboard = null
    this.scanner = null
    this.external = false
    const state = this.set('stopped')
    // The venv's python.exe is a launcher; the real one is its child.
    for (const child of children) {
      if (child?.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    }
    return state
  }

  /** Bring in the standalone copy's history. The original is only read. */
  async import(): Promise<{ ok: boolean; error?: string }> {
    const from = this.original()
    if (!from) return { ok: false, error: 'No existing Game Hunter folder was found.' }
    // Its databases cannot be copied safely while it is writing to them.
    if ((await this.look()).status === 'running') return { ok: false, error: 'Close the Game Hunter that is running first, then try again.' }
    try {
      const home = this.home()
      mkdirSync(home, { recursive: true })
      cpSync(join(from, 'data'), join(home, 'data'), {
        recursive: true,
        filter: (path) => !/(__pycache__|scanner\.pid|\.(png|html|py))$/.test(path)
      })
      copyFileSync(join(from, 'config.yaml'), join(home, 'config.yaml'))
      if (!existsSync(join(home, 'profile.json'))) {
        writeFileSync(join(home, 'profile.json'), JSON.stringify(this.readProfile(from), null, 2))
      }
      this.cache = null
      this.emit('state', this.state())
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /** The standalone version kept these in its source; here they are settings. */
  private readProfile(from: string): Record<string, unknown> {
    const read = (name: string): string => {
      const file = join(from, 'radar', name)
      return existsSync(file) ? readFileSync(file, 'utf8') : ''
    }
    const fit = read('fit.py')
    const numbers = (name: string): number[] =>
      (fit.match(new RegExp(`${name}\\s*=\\s*\\{([^}]*)\\}`))?.[1].match(/\d+/g) ?? []).map(Number)
    const portfolio = read('portfolio.py')
    const credentials = portfolio.match(/Path\.home\(\)\/"([^"]+)"\/"([^"]+)"\)\.read_text/)
    return {
      user: Number(fit.match(/^USER\s*=\s*(\d+)/m)?.[1] ?? 0),
      username: read('worker.ps1').match(/-notcontains '([^']+)'/)?.[1] ?? '',
      ownedGroups: numbers('OWNED_GROUPS'),
      projects: numbers('PROJECTS'),
      analytica: portfolio.match(/^ANALYTICA\s*=\s*"([^"]+)"/m)?.[1] ?? '',
      analyticaCredentials: credentials ? `~/${credentials[1]}/${credentials[2]}` : ''
    }
  }

  /** What is known about your own games, from this copy or the standalone one. */
  portfolio(): Record<string, HunterGame> {
    const original = this.original()
    const files = [join(this.home(), 'data', 'portfolio.json'), ...(original ? [join(original, 'data', 'portfolio.json')] : [])]
    const file = files.find((f) => existsSync(f))
    if (!file) return {}
    const mtime = statSync(file).mtimeMs
    if (this.cache?.file === file && this.cache.mtime === mtime) return this.cache.games
    try {
      this.cache = { file, mtime, games: JSON.parse(readFileSync(file, 'utf8')) as Record<string, HunterGame> }
      return this.cache.games
    } catch {
      return {}
    }
  }
}

export const hunter = new Hunter()
