import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AnalyticsDay, PortfolioGame, Project, ProjectAnalytics } from '@shared/types'
import { hunter } from './hunter'
import { lookupUniverseId } from './roblox'
import { getRobloxApiKey } from './robloxAssets'

/*
  How a project's game is doing. Players, visits and likes are public. Session
  length, retention and revenue come from Roblox's analytics API, which needs a
  key with the "universe.analytics:read" scope; without one, whatever Game
  Hunter last recorded is shown with its date.
*/

const PUBLIC_MS = 60_000
const DAILY_MS = 60 * 60_000
const KEEP_MS = 8 * 86_400_000
const DAY = 86_400

const METRICS: Record<string, string> = {
  dau: 'DailyActiveUsers',
  session: 'AverageSessionLengthMinutes',
  d1: 'ForwardD1Retention',
  revenue: 'DailyRevenue',
  visits: 'Visits'
}

type Daily = Pick<ProjectAnalytics, 'daily' | 'dailySource' | 'dailyNote'>

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`Roblox answered ${status}.`)
  }
}

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new HttpError(response.status)
  return (await response.json()) as T
}

// ---- samples: Roblox publishes no history of its own ------------------------

let samples: Record<string, [number, number][]> | null = null
const samplesFile = (): string => join(app.getPath('userData'), 'ccu-history.json')

function record(universe: string, ccu: number): [number, number][] {
  if (!samples) {
    try {
      samples = JSON.parse(readFileSync(samplesFile(), 'utf8')) as Record<string, [number, number][]>
    } catch {
      samples = {}
    }
  }
  const now = Math.round(Date.now() / 1000)
  const kept = (samples[universe] ?? []).filter(([at]) => at * 1000 > Date.now() - KEEP_MS)
  // Every five minutes is plenty for a line, and keeps the file small.
  if (!kept.length || now - kept[kept.length - 1][0] >= 300) {
    kept.push([now, ccu])
    samples[universe] = kept
    writeFileSync(samplesFile(), JSON.stringify(samples))
  }
  return kept
}

// ---- the private numbers ----------------------------------------------------

function analyticsKeys(): string[] {
  const keys = [getRobloxApiKey(), process.env.ROBLOX_ANALYTICS_KEY]
  const file = join(homedir(), '.game-hunter', 'analytics.keys')
  if (existsSync(file)) keys.push(...readFileSync(file, 'utf8').replace(/^\ufeff/, '').split(/\r?\n/))
  return [...new Set(keys.map((k) => k?.trim()).filter((k): k is string => Boolean(k)))]
}

interface MetricReply {
  done?: boolean
  path?: string
  response?: { values?: { dataPoints?: { time: string; value: number | null }[] }[] }
}

async function metric(key: string, universe: string, name: string): Promise<[string, number][]> {
  const base = 'https://apis.roblox.com/analytics-query-api/'
  const headers = { 'x-api-key': key, 'Content-Type': 'application/json' }
  const today = new Date().toISOString().slice(0, 10)
  const from = new Date(Date.now() - 14 * DAY * 1000).toISOString().slice(0, 10)
  let reply = await getJson<MetricReply>(`${base}v1/universes/${universe}/metrics`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      metric: name,
      granularity: 'OneDay',
      startTime: `${from}T00:00:00Z`,
      endTime: `${today}T00:00:00Z`,
      breakdown: []
    })
  })
  // Roblox answers with an operation to ask again about, and no callback.
  for (let wait = 1; !reply.done; wait++) {
    if (wait > 6 || !reply.path?.startsWith(`v1/universes/${universe}/operations/`)) throw new Error('Roblox did not finish the report.')
    await new Promise((resolve) => setTimeout(resolve, wait * 1000))
    reply = await getJson<MetricReply>(base + reply.path, { headers })
  }
  return (reply.response?.values ?? [])
    .flatMap((v) => v.dataPoints ?? [])
    .filter((p) => p.value !== null)
    .map((p) => [p.time.slice(0, 10), p.value as number])
}

function fromHunter(universe: string, why: string): Daily {
  const game = hunter.portfolio()[universe]
  const daily = Object.entries(game?.daily ?? {})
    .map(([date, day]) => ({ ...day, date }))
    .sort((a, b) => a.date.localeCompare(b.date))
  return { daily, dailySource: daily.length ? 'game-hunter' : null, dailyNote: why }
}

async function loadDaily(universe: string): Promise<Daily> {
  let why =
    'Session length, retention and revenue need a Roblox API key with the universe.analytics:read scope. Add it in Settings → Roblox.'
  for (const key of analyticsKeys()) {
    try {
      const days = new Map<string, AnalyticsDay>()
      for (const [field, name] of Object.entries(METRICS)) {
        let points: [string, number][] = []
        try {
          points = await metric(key, universe, name)
        } catch (err) {
          // The first tells whether this key works; a later one is just a gap.
          if (field === 'dau' || (err instanceof HttpError && err.status === 429)) throw err
        }
        for (const [date, value] of points) days.set(date, { ...(days.get(date) ?? { date }), [field]: value })
      }
      const daily = [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
      return { daily, dailySource: 'roblox', dailyNote: daily.length ? null : 'Roblox has no daily numbers for this game yet.' }
    } catch (err) {
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
        why = 'Your Roblox API key cannot read this game’s analytics. Give it the universe.analytics:read scope for this experience.'
      } else why = `Roblox analytics could not be read. ${err instanceof Error ? err.message : ''}`.trim()
    }
  }
  return fromHunter(universe, why)
}

// ---- putting it together ----------------------------------------------------

const cached = new Map<string, { at: number; value: Promise<ProjectAnalytics> }>()
const cachedDaily = new Map<string, { at: number; value: Promise<Daily> }>()
const universes = new Map<string, string>()

async function load(universe: string, fresh: boolean): Promise<ProjectAnalytics> {
  let daily = cachedDaily.get(universe)
  if (!daily || fresh || Date.now() - daily.at > DAILY_MS) {
    daily = { at: Date.now(), value: loadDaily(universe) }
    cachedDaily.set(universe, daily)
  }
  const [games, votes, days] = await Promise.all([
    getJson<{ data?: { name: string; playing: number; visits: number; favoritedCount: number }[] }>(
      `https://games.roblox.com/v1/games?universeIds=${universe}`
    ),
    getJson<{ data?: { upVotes: number; downVotes: number }[] }>(
      `https://games.roblox.com/v1/games/votes?universeIds=${universe}`
    ).catch(() => ({ data: [] })),
    daily.value
  ])
  const game = games.data?.[0]
  if (!game) throw new Error(`Roblox has no public game with universe ID ${universe}.`)
  const history = record(universe, game.playing)
  const yesterday = Date.now() / 1000 - DAY
  const then = history.reduce<[number, number] | null>(
    (best, s) => (Math.abs(s[0] - yesterday) < Math.abs((best?.[0] ?? 0) - yesterday) ? s : best),
    null
  )
  const vote = votes.data?.[0]
  const total = (vote?.upVotes ?? 0) + (vote?.downVotes ?? 0)
  return {
    ok: true,
    error: null,
    name: game.name,
    ccu: game.playing,
    ccuDelta: then && Math.abs(then[0] - yesterday) < 1800 ? game.playing - then[1] : null,
    visits: game.visits,
    favorites: game.favoritedCount,
    likes: total ? vote!.upVotes / total : null,
    at: Date.now(),
    history,
    ...days
  }
}

const failed = (error: string): ProjectAnalytics => ({
  ok: false,
  error,
  name: null,
  ccu: null,
  ccuDelta: null,
  visits: null,
  favorites: null,
  likes: null,
  at: Date.now(),
  history: [],
  daily: [],
  dailySource: null,
  dailyNote: null
})

/** Null when no Roblox game is linked to the project. */
export async function projectAnalytics(project: Project, fresh = false): Promise<ProjectAnalytics | null> {
  const { placeId } = project.roblox
  let universe = project.roblox.universeId?.trim() || (placeId ? universes.get(placeId) : undefined)
  if (!universe && placeId) {
    const found = await lookupUniverseId(placeId)
    if (!found) return failed(`Roblox does not say which game place ${placeId} belongs to.`)
    universe = String(found)
    universes.set(placeId, universe)
  }
  if (!universe || !/^\d+$/.test(universe)) return null
  const hit = cached.get(universe)
  if (hit && !fresh && Date.now() - hit.at < PUBLIC_MS) return hit.value
  const value = load(universe, fresh).catch((err) => failed(err instanceof Error ? err.message : String(err)))
  cached.set(universe, { at: Date.now(), value })
  return value
}

/** Games Game Hunter already knows are yours, for linking one to a project. */
export function portfolioGames(): PortfolioGame[] {
  return Object.entries(hunter.portfolio())
    .filter(([id]) => Number(id) > 0)
    .map(([universeId, g]) => ({ universeId, placeId: String(g.place ?? ''), name: g.name || g.title || universeId }))
    .sort((a, b) => a.name.localeCompare(b.name))
}
