import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { AppSettings, RadarDigest, RadarRun, RedditCandidate } from '@shared/types'
import { loadState } from './store'
import { withStudioPolicy } from './studioPolicy'
import { fetchMany, hasRedditCredentials } from './reddit'
import { shortlist } from './radarScore'

/**
 * A daily read of what game developers are talking about.
 *
 * The problem this solves is not "show me popular posts" — Reddit already does
 * that, and it is why the front page is mostly screenshots. Popularity and
 * usefulness are different quantities: a beautiful screenshot earns thousands
 * of upvotes and teaches nothing, while a postmortem with real numbers in it
 * gets two hundred and is worth an afternoon.
 *
 * So the pipeline separates the two jobs. Arithmetic picks what is *moving* —
 * rate rather than total, comments weighted above upvotes, duplicates collapsed
 * — because that part is mechanical and cheap. Then a model reads what survived
 * and decides what is *worth knowing*, which needs judgement and costs money,
 * and is affordable precisely because the first stage cut the list down.
 */

const RUN_TIMEOUT_MS = 10 * 60 * 1000
/** Digests kept on disk. Roughly a year of daily reading. */
const KEEP_DIGESTS = 400

function radarDir(): string {
  const dir = join(app.getPath('userData'), 'radar')
  mkdirSync(dir, { recursive: true })
  return dir
}

function dateKey(at = Date.now()): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * What the model is asked to do.
 *
 * Most of this prompt is spent on the distinction the whole feature turns on,
 * because a model handed a list sorted by engagement will happily hand back the
 * same list with prettier words. It is told what to demote by name, told to say
 * so when a quiet day is quiet rather than promoting filler to reach a count,
 * and told that the takeaway is the reason an entry exists — an entry that
 * cannot produce one does not belong in the digest.
 */
function buildPrompt(candidates: RedditCandidate[], considered: number, brief: string): string {
  return `You are the editor of a daily game-development radar, reading on behalf of one working developer. Below are ${candidates.length} recent Reddit posts, already filtered from ${considered} by how fast they are moving. Read them and produce today's digest.

The judgement you are here to make: **popular is not the same as useful.** The list is sorted by engagement, and that ordering is not the answer — it is the raw material. A post with 4,000 upvotes may be worth nothing. A clip with 180 upvotes showing a mechanic nobody has seen before may be the most valuable thing on the page.

What counts as useful, for this reader:

${brief}

Return **only** JSON, no prose around it, in exactly this shape:

{
  "summary": "one sentence on the shape of the day",
  "signals": [
    {
      "title": "the idea or mechanic itself, in your words, not the poster's headline",
      "why": "what it actually does, and why it is drawing attention. Two sentences at most.",
      "takeaway": "how this reader could use it in a game of their own. Concrete and specific. If you cannot write this, drop the entry.",
      "subreddit": "gamedev",
      "ups": 0,
      "comments": 0,
      "url": "the post url, copied exactly"
    }
  ],
  "trends": [
    {
      "theme": "the pattern across several posts — a kind of mechanic, a shape of game, a design approach recurring. Not a single post restated.",
      "direction": "rising | steady | fading",
      "evidence": "what makes you say so — which posts, how many, what they have in common",
      "sources": ["the urls of the posts this is drawn from, copied exactly"]
    }
  ],
  "ideas": [
    {
      "idea": "something worth building or trying, suggested by today's reading",
      "rationale": "which signal or trend points at it"
    }
  ]
}

Rules:
- At most 8 signals, and fewer when the day deserves fewer. Most days will have three or four things genuinely worth borrowing, and a thin day honestly reported is far more useful than eight entries padded out to look busy.
- A trend needs at least two independent posts behind it. One post is a signal, not a trend. If nothing recurs, return an empty list and say so in the summary.
- Ideas must come from what you read today. No general game-design advice — if it could have been written without reading these posts, it does not belong.
- Copy ups, comments, subreddit and url exactly from the input. Do not invent or adjust them.
- Never include a post you cannot write a real takeaway for.

The posts:

${JSON.stringify(candidates, null, 1)}`
}

/** Pull the digest object out of whatever the model wrapped it in. */
function parseDigest(output: string): Record<string, unknown> | null {
  const direct = output.trim()
  const fenced = direct.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : direct
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(body.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return null
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Trust the model for prose and the input for numbers. */
function buildDigest(
  parsed: Record<string, unknown>,
  candidates: RedditCandidate[],
  meta: { considered: number; subreddits: string[]; errors: string[] }
): RadarDigest {
  const byUrl = new Map(candidates.map((c) => [c.url, c]))

  const signals = Array.isArray(parsed.signals) ? parsed.signals : []
  return {
    date: dateKey(),
    generatedAt: Date.now(),
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    signals: signals.slice(0, 8).map((s: any) => {
      // Counts come from the post, never from the model: a hallucinated score
      // would quietly turn the digest into fiction.
      const source = byUrl.get(String(s?.url ?? ''))
      return {
        title: String(s?.title ?? '').trim(),
        why: String(s?.why ?? '').trim(),
        takeaway: String(s?.takeaway ?? '').trim(),
        subreddit: source?.subreddit ?? String(s?.subreddit ?? ''),
        ups: source?.ups ?? 0,
        comments: source?.comments ?? 0,
        url: String(s?.url ?? '')
      }
    }),
    trends: (Array.isArray(parsed.trends) ? parsed.trends : []).slice(0, 8).map((t: any) => ({
      theme: String(t?.theme ?? '').trim(),
      direction: ['rising', 'steady', 'fading'].includes(t?.direction) ? t.direction : 'steady',
      evidence: String(t?.evidence ?? '').trim(),
      // Only urls that were actually in the input: a citation to a post that
      // does not exist is worse than no citation.
      sources: (Array.isArray(t?.sources) ? t.sources : [])
        .map(String)
        .filter((u: string) => byUrl.has(u))
        .slice(0, 6)
    })),
    ideas: (Array.isArray(parsed.ideas) ? parsed.ideas : []).slice(0, 8).map((i: any) => ({
      idea: String(i?.idea ?? '').trim(),
      rationale: String(i?.rationale ?? '').trim()
    })),
    postsConsidered: meta.considered,
    candidates: candidates.length,
    subreddits: meta.subreddits,
    errors: meta.errors,
    pool: candidates.map((c) => ({
      title: c.title,
      subreddit: c.subreddit,
      ups: c.ups,
      comments: c.comments,
      url: c.url
    }))
  }
}

class Radar extends EventEmitter {
  private timer: NodeJS.Timeout | null = null
  private run: RadarRun | null = null
  /** The date key of the last run, so a day is not read twice. */
  private lastRunDate: string | null = null

  start(): void {
    if (this.timer) return
    // Checked every ten minutes; the hour it fires on is a setting.
    this.timer = setInterval(() => void this.maybeRun(), 10 * 60 * 1000)
    setTimeout(() => void this.maybeRun(), 45_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  current(): RadarRun | null {
    return this.run
  }

  busy(): boolean {
    return this.run?.status === 'collecting' || this.run?.status === 'thinking'
  }

  /** Every digest on disk, newest first. */
  list(): RadarDigest[] {
    try {
      return readdirSync(radarDir())
        .filter((f) => f.endsWith('.json'))
        .sort()
        .reverse()
        .slice(0, KEEP_DIGESTS)
        .map((f) => {
          try {
            return JSON.parse(readFileSync(join(radarDir(), f), 'utf8')) as RadarDigest
          } catch {
            return null
          }
        })
        .filter((d): d is RadarDigest => d !== null)
    } catch {
      return []
    }
  }

  private async maybeRun(): Promise<void> {
    const settings = loadState().settings
    if (settings.radarHour < 0 || this.busy()) return
    if (!hasRedditCredentials()) return

    const today = dateKey()
    if (this.lastRunDate === today) return
    if (new Date().getHours() < settings.radarHour) return
    // Already read today in a previous session.
    if (existsSync(join(radarDir(), `${today}.json`))) {
      this.lastRunDate = today
      return
    }
    this.lastRunDate = today
    await this.collectAndRead(settings)
  }

  /** Run now, whatever the schedule says. */
  async runNow(): Promise<{ ok: boolean; error?: string }> {
    if (this.busy()) return { ok: false, error: 'A radar run is already going.' }
    if (!hasRedditCredentials()) {
      return { ok: false, error: 'No Reddit app credentials set. Add them in Settings → Radar.' }
    }
    return this.collectAndRead(loadState().settings)
  }

  private setRun(patch: Partial<RadarRun>): void {
    this.run = { ...(this.run as RadarRun), ...patch }
    this.emit('run', this.run)
  }

  private async collectAndRead(settings: AppSettings): Promise<{ ok: boolean; error?: string }> {
    this.run = {
      status: 'collecting',
      startedAt: Date.now(),
      finishedAt: null,
      note: `Reading ${settings.radarSubreddits.length} subreddits…`,
      error: null
    }
    this.emit('run', this.run)

    const { posts, errors } = await fetchMany(settings.radarSubreddits)
    if (posts.length === 0) {
      const error = errors[0] ?? 'No posts came back from any subreddit.'
      this.setRun({ status: 'failed', finishedAt: Date.now(), error, note: '' })
      return { ok: false, error }
    }

    const { candidates, considered } = shortlist(posts, {
      lookbackHours: settings.radarLookbackHours,
      limit: settings.radarCandidates
    })
    if (candidates.length === 0) {
      const error = 'Nothing recent enough was moving; try a longer lookback.'
      this.setRun({ status: 'failed', finishedAt: Date.now(), error, note: '' })
      return { ok: false, error }
    }

    this.setRun({
      status: 'thinking',
      note: `Reading ${candidates.length} posts of ${considered}…`
    })

    const result = await this.think(
      settings,
      buildPrompt(candidates, considered, settings.radarBrief)
    )
    if (!result.ok) {
      this.setRun({ status: 'failed', finishedAt: Date.now(), error: result.error, note: '' })
      return { ok: false, error: result.error }
    }

    const parsed = parseDigest(result.output)
    if (!parsed) {
      const error = 'The reading came back in a shape this could not parse.'
      this.setRun({ status: 'failed', finishedAt: Date.now(), error, note: '' })
      return { ok: false, error }
    }

    const digest = buildDigest(parsed, candidates, {
      considered,
      subreddits: settings.radarSubreddits,
      errors
    })
    writeFileSync(join(radarDir(), `${digest.date}.json`), JSON.stringify(digest, null, 2), 'utf8')

    this.setRun({ status: 'done', finishedAt: Date.now(), note: '' })
    this.emit('digest', digest)
    return { ok: true }
  }

  /** Hand the posts to a non-interactive Claude and collect what it says. */
  private think(
    settings: AppSettings,
    prompt: string
  ): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
    return new Promise((resolve) => {
      // Its own folder rather than a project's: this run reads Reddit, not code,
      // and has no business being anywhere near a repository.
      const cwd = radarDir()
      const child = spawn('cmd.exe', ['/d', '/s', '/c', withStudioPolicy(settings.radarCommand)], {
        cwd,
        windowsVerbatimArguments: true,
        env: childEnv(),
        stdio: ['pipe', 'pipe', 'pipe']
      })

      let out = ''
      let err = ''
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8')
      })
      child.stderr?.on('data', (d: Buffer) => {
        err += d.toString('utf8')
      })

      const timer = setTimeout(() => child.kill(), RUN_TIMEOUT_MS)
      let settled = false
      const finish = (result: { ok: true; output: string } | { ok: false; error: string }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }

      child.on('error', (e) => finish({ ok: false, error: e.message }))
      child.on('exit', (code) => {
        if (code === 0) finish({ ok: true, output: out })
        else finish({ ok: false, error: err.trim() || `The command exited with code ${code}.` })
      })

      try {
        child.stdin?.end(prompt)
      } catch {
        // The process can die before stdin is writable; onExit reports it.
      }
    })
  }
}

/** As elsewhere: strip the markers that would make this look like a sub-session. */
function childEnv(): Record<string, string> {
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

export const radar = new Radar()
export { buildPrompt, parseDigest, buildDigest, dateKey }
