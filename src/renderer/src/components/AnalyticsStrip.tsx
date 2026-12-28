import { useCallback, useEffect, useState } from 'react'
import type { AnalyticsDay, PortfolioGame, ProjectAnalytics } from '@shared/types'
import { useStore } from '../state'

const REFRESH_MS = 60_000

const compact = (n: number): string =>
  n >= 10_000 ? Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n) : n.toLocaleString()

/** The newest day that has this number; Roblox fills them in at different times. */
function latest(daily: AnalyticsDay[], field: Exclude<keyof AnalyticsDay, 'date'>): { value: number; date: string } | null {
  for (let i = daily.length - 1; i >= 0; i--) {
    const value = daily[i][field]
    if (value !== undefined) return { value, date: daily[i].date }
  }
  return null
}

function minutes(value: number): string {
  const m = Math.floor(value)
  return `${m}m ${Math.round((value - m) * 60)}s`
}

function Spark({ points }: { points: [number, number][] }): JSX.Element | null {
  if (points.length < 3) return null
  const [w, h] = [72, 16]
  const t0 = points[0][0]
  const span = points[points.length - 1][0] - t0 || 1
  const top = Math.max(...points.map((p) => p[1]), 1)
  const line = points.map(([t, v]) => `${(((t - t0) / span) * w).toFixed(1)},${(h - 1 - (v / top) * (h - 2)).toFixed(1)}`)
  return (
    <svg className="stats-spark" width={w} height={h} role="img" aria-label="Players over the last day">
      <polyline points={line.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

/** How the project's game is doing, above the session that is changing it. */
export function AnalyticsStrip({ projectId }: { projectId: string }): JSX.Element | null {
  const roblox = useStore((s) => s.projects.find((p) => p.id === projectId)?.roblox)
  const path = useStore((s) => s.projects.find((p) => p.id === projectId)?.path)
  const [data, setData] = useState<ProjectAnalytics | null>(null)
  const [isRoblox, setIsRoblox] = useState(false)
  const [busy, setBusy] = useState(false)
  const link = roblox?.universeId || roblox?.placeId || null

  const load = useCallback(
    async (fresh = false): Promise<void> => {
      setBusy(true)
      setData(await window.api.analytics.get(projectId, fresh))
      setBusy(false)
    },
    [projectId]
  )

  useEffect(() => {
    setData(null)
    if (!link) return
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [link, load])

  useEffect(() => {
    if (!link && path) void window.api.rojo.projectFiles(path).then((files) => setIsRoblox(files.length > 0))
  }, [link, path])

  if (!link) return isRoblox ? <LinkGame projectId={projectId} /> : null
  if (!data) return <div className="game-strip game-strip--quiet">Loading game stats…</div>
  if (!data.ok) {
    return (
      <div className="game-strip game-strip--quiet">
        <span>{data.error}</span>
        <button className="tool" onClick={() => void load(true)} disabled={busy}>
          Try again
        </button>
      </div>
    )
  }

  const session = latest(data.daily, 'session')
  const dau = latest(data.daily, 'dau')
  const d1 = latest(data.daily, 'd1')
  const revenue = latest(data.daily, 'revenue')
  const day = (date: string): string =>
    `${data.dailySource === 'game-hunter' ? 'Last recorded by Game Hunter' : 'Roblox analytics'}, ${date}`

  return (
    <div className="game-strip" title={data.name ?? undefined}>
      <span className="game-stat" title="Playing right now">
        <b>{compact(data.ccu ?? 0)}</b> playing
        {data.ccuDelta !== null && data.ccuDelta !== 0 && (
          <i className={data.ccuDelta > 0 ? 'up' : 'down'} title="Against this time yesterday">
            {data.ccuDelta > 0 ? '+' : '−'}
            {compact(Math.abs(data.ccuDelta))}
          </i>
        )}
      </span>
      <Spark points={data.history.filter(([t]) => t * 1000 > Date.now() - 86_400_000)} />
      {session && (
        <span className="game-stat" title={day(session.date)}>
          <b>{minutes(session.value)}</b> avg session
        </span>
      )}
      {dau && (
        <span className="game-stat" title={day(dau.date)}>
          <b>{compact(dau.value)}</b> daily players
        </span>
      )}
      {d1 && (
        <span className="game-stat" title={`New players back the next day. ${day(d1.date)}`}>
          <b>{(d1.value * 100).toFixed(1)}%</b> day 1
        </span>
      )}
      {revenue && (
        <span className="game-stat" title={day(revenue.date)}>
          <b>{compact(Math.round(revenue.value))}</b> R$/day
        </span>
      )}
      <span className="game-stat">
        <b>{compact(data.visits ?? 0)}</b> visits
      </span>
      {data.likes !== null && (
        <span className="game-stat">
          <b>{Math.round(data.likes * 100)}%</b> liked
        </span>
      )}
      <span className="term-toolbar-spacer" />
      {data.dailyNote && (
        <span className="game-note" title={data.dailyNote}>
          {data.dailySource === 'game-hunter' ? `as of ${data.daily[data.daily.length - 1].date}` : 'session stats need a key'}
        </span>
      )}
      <button className="tool" onClick={() => void load(true)} disabled={busy} title="Refresh" aria-label="Refresh game stats">
        ↻
      </button>
    </div>
  )
}

function LinkGame({ projectId }: { projectId: string }): JSX.Element {
  const updateRoblox = useStore((s) => s.updateRoblox)
  const [open, setOpen] = useState(false)
  const [games, setGames] = useState<PortfolioGame[]>([])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function show(): Promise<void> {
    setOpen(true)
    setGames(await window.api.analytics.games())
  }

  async function link(): Promise<void> {
    const placeId = draft.match(/games\/(\d+)/)?.[1] ?? draft.trim().match(/^\d+$/)?.[0]
    if (!placeId) return setError('Paste the game’s page address, or its place ID.')
    const universe = await window.api.roblox.lookupUniverse(placeId)
    if (universe === null) return setError(`Roblox does not say which game place ${placeId} belongs to.`)
    updateRoblox(projectId, { placeId, universeId: String(universe) })
  }

  if (!open) {
    return (
      <div className="game-strip game-strip--quiet">
        <button className="tool" onClick={() => void show()}>
          Show this game’s stats…
        </button>
      </div>
    )
  }
  return (
    <form
      className="game-strip"
      onKeyDown={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault()
        void link()
      }}
    >
      {games.length > 0 && (
        <select
          value=""
          aria-label="One of your games"
          onChange={(e) => {
            const game = games.find((g) => g.universeId === e.target.value)
            if (game) updateRoblox(projectId, { universeId: game.universeId, ...(game.placeId ? { placeId: game.placeId } : {}) })
          }}
        >
          <option value="">Pick one of your games…</option>
          {games.map((g) => (
            <option key={g.universeId} value={g.universeId}>
              {g.name}
            </option>
          ))}
        </select>
      )}
      <input
        autoFocus
        value={draft}
        placeholder="roblox.com/games/… or a place ID"
        onChange={(e) => {
          setDraft(e.target.value)
          setError(null)
        }}
      />
      <button className="btn btn--tiny btn--primary" type="submit" disabled={!draft.trim()}>
        Link
      </button>
      <button className="btn btn--tiny" type="button" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {error && <span className="game-error">{error}</span>}
    </form>
  )
}
