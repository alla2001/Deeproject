import { useEffect, useRef, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview'
import type { HunterState } from '@shared/types'
import { useStore } from '../state'

const PAGES = [
  { path: '', label: 'Discover' },
  { path: 'my-games', label: 'My games' }
]

/** Game Hunter, running behind the app and shown in a tab. */
export function HunterPanel(_props: IDockviewPanelProps): JSX.Element {
  const [state, setState] = useState<HunterState | null>(null)
  const [page, setPage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const autoStart = useStore((s) => s.settings.gameHunterAutoStart)
  const updateSettings = useStore((s) => s.updateSettings)
  const asked = useRef(false)

  useEffect(() => {
    const off = window.api.hunter.onState(setState)
    void window.api.hunter.state().then((now) => {
      setState(now)
      // With history waiting to be brought in, that choice comes first.
      if (now.status !== 'stopped' || now.importFrom || asked.current) return
      asked.current = true
      void window.api.hunter.start()
    })
    return off
  }, [])

  async function bringIn(): Promise<void> {
    setError(null)
    const result = await window.api.hunter.importExisting()
    if (result.ok) void window.api.hunter.start()
    else setError(result.error ?? 'The history could not be copied.')
  }

  return (
    <div className="radar hunter">
      <div className="radar-bar">
        <span className="radar-title">Game Hunter</span>
        {state?.url &&
          PAGES.map((p) => (
            <button key={p.path} className={`tool${page === p.path ? ' tool--here' : ''}`} onClick={() => setPage(p.path)}>
              {p.label}
            </button>
          ))}
        <span className="spacer" />
        {state?.status === 'running' && state.message && <span className="muted">{state.message}</span>}
        <label className="checkbox" title="Keeps scanning for games whenever Deeproject is open">
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(e) => updateSettings({ gameHunterAutoStart: e.target.checked })}
          />
          start with Deeproject
        </label>
        {state?.external && (
          <span className="muted" title="To use the built-in one instead, close that copy and reopen this tab. Its history can then be copied over.">
            showing the copy you started yourself
          </span>
        )}
        {state?.status === 'running' && !state.external && (
          <button className="btn btn--tiny" onClick={() => void window.api.hunter.stop()}>
            Stop
          </button>
        )}
      </div>
      {state?.url ? (
        <div className="watch-stage">
          <webview key={page} src={state.url + page} partition="persist:game-hunter" />
        </div>
      ) : (
        <div className="radar-body">
          <div className="radar-empty">
            {(error || state?.status === 'error') && <div className="notion-error">{error ?? state?.message}</div>}
            {state?.status === 'installing' || state?.status === 'starting' ? (
              <p>{state.message}</p>
            ) : state?.importFrom ? (
              <>
                <h3>Bring in your existing Game Hunter?</h3>
                <p className="muted">
                  Copies the history and settings from <code>{state.importFrom}</code>. The original stays as it is; run
                  only one of the two from now on.
                </p>
                <div className="row">
                  <button className="btn btn--primary" onClick={() => void bringIn()}>
                    Copy it and start
                  </button>
                  <button className="btn" onClick={() => void window.api.hunter.start()}>
                    Start empty
                  </button>
                </div>
              </>
            ) : state ? (
              <button className="btn btn--primary" onClick={() => void window.api.hunter.start()}>
                Start Game Hunter
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
