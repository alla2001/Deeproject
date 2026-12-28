import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { Project, TriageRun } from '@shared/types'
import { loadState, saveState } from './store'
import { listPosts } from './discord'
import { mcpReady, writeConfig } from './mcp'
import { withStudioPolicy } from './studioPolicy'

/**
 * Works new bug reports into tasks while you are doing something else.
 *
 * A report from a player is usually a sentence — "the UI comes behind
 * settings" — and the distance between that and something actionable is an
 * hour of reading code. That hour is the same shape every time: read the
 * report properly, find the code that would produce it, write down what you
 * found. It is exactly what a session with the repo in front of it can do
 * unattended, and exactly the work that piles up while you are shipping.
 *
 * So: watch the forum, and when something arrives that has not been looked at,
 * run one non-interactive Claude in that project's folder with the project's
 * own tools attached. What comes back is a task on the board with a diagnosis
 * in it, and a notification saying there is something to review.
 *
 * Three things keep this from being a liability:
 *
 * - **A report is claimed before the run starts.** If the app dies mid-run that
 *   report is not picked up again on restart, because the alternative — a crash
 *   loop that files the same task forty times — is much worse than one report
 *   going unhandled.
 * - **One run at a time per project**, and a cap per sweep. A forum that gets
 *   twenty reports overnight should not start twenty sessions at once.
 * - **Draft by default.** The run reaches a tool server that refuses to write
 *   to Discord at all; see `WRITES_TO_DISCORD` in mcp.ts. Filing a task is
 *   reviewable. Talking to your players is not.
 */

/** Reports started per sweep, however many are waiting. */
const MAX_PER_SWEEP = 3
/** A run that has not finished by now is not going to. */
const RUN_TIMEOUT_MS = 15 * 60 * 1000
/** Enough of the agent's output to see what it decided. */
const OUTPUT_LIMIT = 8000
/** Runs remembered for the panel; older ones fall off. */
const HISTORY_LIMIT = 40

interface Live {
  child: ChildProcess
  timer: NodeJS.Timeout
}

class TriageWatcher extends EventEmitter {
  private timer: NodeJS.Timeout | null = null
  private runs: TriageRun[] = []
  /** projectId -> the run in flight for it. */
  private live = new Map<string, Live>()
  /** Guards against a sweep starting while the previous one is still polling. */
  private sweeping = false

  start(): void {
    if (this.timer) return
    // One minute is the resolution; each project decides how often it is due.
    this.timer = setInterval(() => void this.sweep(), 60_000)
    // Not immediately on launch: the app has a window to put up first.
    setTimeout(() => void this.sweep(), 20_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const [, entry] of this.live) {
      clearTimeout(entry.timer)
      entry.child.kill()
    }
    this.live.clear()
  }

  history(): TriageRun[] {
    return this.runs
  }

  busy(projectId: string): boolean {
    return this.live.has(projectId)
  }

  /** projectId -> when it was last checked, for the settings screen. */
  private lastSwept = new Map<string, number>()

  private due(project: Project): boolean {
    const every = Math.max(1, project.triage.intervalMinutes) * 60_000
    const last = this.lastSwept.get(project.id) ?? 0
    return Date.now() - last >= every
  }

  private async sweep(): Promise<void> {
    if (this.sweeping || !mcpReady()) return
    this.sweeping = true
    try {
      for (const project of loadState().projects) {
        if (!project.triage.enabled) continue
        if (!project.discord.channel) continue
        if (this.live.has(project.id)) continue
        if (!this.due(project)) continue
        this.lastSwept.set(project.id, Date.now())
        await this.sweepProject(project)
      }
    } catch (err) {
      console.error('[triage] sweep failed', err)
    } finally {
      this.sweeping = false
    }
  }

  private async sweepProject(project: Project): Promise<void> {
    const board = await listPosts(project.discord.channel!, false)
    if (!board.ok) {
      console.error('[triage] could not read the forum:', board.error)
      return
    }

    const seen = new Set(project.triage.seen)
    const fresh = board.posts.filter((p) => !seen.has(p.id)).slice(0, MAX_PER_SWEEP)

    // The very first sweep would otherwise triage the entire back catalogue.
    // Everything already there is taken as known; only what arrives from now on
    // is new.
    if (project.triage.seen.length === 0) {
      this.remember(
        project.id,
        board.posts.map((p) => p.id)
      )
      console.log(`[triage] ${project.name}: adopting ${board.posts.length} existing report(s)`)
      return
    }

    for (const post of fresh) {
      // Claimed before the run starts, not after it succeeds.
      this.remember(project.id, [post.id])
      await this.run(project, post.id, post.title)
    }
  }

  /** Record reports as handled, straight to disk. */
  private remember(projectId: string, ids: string[]): void {
    const state = loadState()
    const project = state.projects.find((p) => p.id === projectId)
    if (!project) return
    const merged = new Set([...project.triage.seen, ...ids])
    // Unbounded growth over a project's life is pointless; a forum's recent
    // window is all that is ever compared against.
    project.triage.seen = [...merged].slice(-500)
    saveState(state, true)
  }

  /** Start one triage run and resolve when it finishes. */
  async run(project: Project, reportId: string, reportTitle: string): Promise<void> {
    if (this.live.has(project.id)) return
    if (!existsSync(project.path)) {
      console.error(`[triage] ${project.name}: folder is missing`)
      return
    }

    const entry: TriageRun = {
      id: randomUUID(),
      projectId: project.id,
      reportId,
      reportTitle,
      status: 'running',
      startedAt: Date.now(),
      finishedAt: null,
      output: '',
      error: null
    }
    this.push(entry)

    const prompt = project.triage.prompt.replaceAll('{id}', reportId)
    const config = writeConfig(project.id, { draft: project.triage.draft })

    // cmd.exe, like every other terminal here: the CLI is a .cmd shim that
    // node cannot spawn directly. The prompt goes on stdin rather than the
    // command line, which has both a length limit and its own quoting rules.
    const command = `${withStudioPolicy(project.triage.command)} --mcp-config "${config}"`
    const child = spawn('cmd.exe', ['/d', '/s', '/c', command], {
      cwd: project.path,
      windowsVerbatimArguments: true,
      env: triageEnv(),
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let out = ''
    let err = ''
    child.stdout?.on('data', (d: Buffer) => {
      out = (out + d.toString('utf8')).slice(-OUTPUT_LIMIT)
      entry.output = out
      this.emit('update', this.runs)
    })
    child.stderr?.on('data', (d: Buffer) => {
      err = (err + d.toString('utf8')).slice(-OUTPUT_LIMIT)
    })

    try {
      child.stdin?.end(prompt)
    } catch {
      // The process can die before stdin is writable; onExit reports it.
    }

    const timer = setTimeout(() => {
      entry.error = 'The run took too long and was stopped.'
      child.kill()
    }, RUN_TIMEOUT_MS)
    this.live.set(project.id, { child, timer })

    await new Promise<void>((resolve) => {
      child.on('error', (e) => {
        entry.error = e.message
        finish(1)
      })
      child.on('exit', (code) => finish(code ?? 0))

      const finish = (code: number): void => {
        if (entry.status !== 'running') return
        clearTimeout(timer)
        this.live.delete(project.id)
        entry.finishedAt = Date.now()
        entry.output = out.trim()
        if (code === 0) {
          entry.status = 'done'
        } else {
          entry.status = 'failed'
          entry.error ??= err.trim() || `The command exited with code ${code}.`
        }
        this.emit('update', this.runs)
        this.emit('finished', entry)
        resolve()
      }
    })
  }

  private push(entry: TriageRun): void {
    this.runs = [entry, ...this.runs].slice(0, HISTORY_LIMIT)
    this.emit('update', this.runs)
  }
}

/**
 * The child's environment. Claude's own session markers are stripped for the
 * same reason terminals strip them: inherited, they make the run look like a
 * nested child session and its transcript is not kept.
 */
function triageEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_NO_ATTACH_CONSOLE
  delete env.NODE_OPTIONS
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_CHILD_SESSION
  delete env.CLAUDE_CODE_SESSION_ID
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_PID
  return env
}

export const triageWatcher = new TriageWatcher()
