import { useEffect, useMemo, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview'
import type { RadarDigest, RadarRun } from '@shared/types'
import { useStore } from '../state'

export type RadarPanelParams = Record<string, unknown>

const DIRECTION_MARK: Record<string, string> = {
  rising: '↑',
  steady: '→',
  fading: '↓'
}

function whenReadable(at: number): string {
  const d = new Date(at)
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
}

/**
 * The daily reading.
 *
 * Laid out in the order the information is worth having: what is happening, the
 * patterns underneath it, then what to do about it. Every signal leads with the
 * radar's own sentence rather than the poster's headline, because the headline
 * is what made it popular and the sentence is what makes it useful. The scores
 * are there, small, at the end — they are evidence for the ranking, not the
 * ranking itself.
 */
export function RadarPanel(props: IDockviewPanelProps<RadarPanelParams>): JSX.Element {
  const [digests, setDigests] = useState<RadarDigest[]>([])
  const [run, setRun] = useState<RadarRun | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  // Three states, not two. Guessing either way before the answer arrives
  // either flashes a setup screen at someone who is already set up, or hides
  // the one thing a new user needs to see.
  const [hasCreds, setHasCreds] = useState<boolean | null>(null)
  // Folded away by default: the point of the digest is that you do not have
  // to read all of it, but being able to is what makes it checkable.
  const [showPool, setShowPool] = useState(false)
  const setModal = useStore((s) => s.setModal)
  const addIdea = useStore((s) => s.addIdea)
  const updateIdea = useStore((s) => s.updateIdea)

  useEffect(() => {
    void window.api.radar.list().then((all) => {
      setDigests(all)
      setSelected((current) => current ?? all[0]?.date ?? null)
    })
    void window.api.radar.current().then(setRun)
    void window.api.radar.hasCredentials().then(setHasCreds)

    const offRun = window.api.radar.onRun(setRun)
    const offDigest = window.api.radar.onDigest((d) => {
      setDigests((prev) => [d, ...prev.filter((p) => p.date !== d.date)])
      setSelected(d.date)
    })
    return () => {
      offRun()
      offDigest()
    }
  }, [])

  useEffect(() => {
    props.api.setTitle('📡 radar')
  }, [props.api])

  const digest = useMemo(
    () => digests.find((d) => d.date === selected) ?? digests[0] ?? null,
    [digests, selected]
  )

  const busy = run?.status === 'collecting' || run?.status === 'thinking'

  /** Send something worth chasing to the place ideas already live. */
  function keep(title: string, body: string): void {
    const idea = addIdea()
    updateIdea(idea.id, { title: title.slice(0, 120), body, tags: ['radar'] })
  }

  return (
    <div className="radar">
      <div className="radar-bar">
        <span className="radar-title">Game Dev Radar</span>
        {digests.length > 1 && (
          <select
            className="radar-picker"
            value={digest?.date ?? ''}
            onChange={(e) => setSelected(e.target.value)}
          >
            {digests.map((d) => (
              <option key={d.date} value={d.date}>
                {d.date}
              </option>
            ))}
          </select>
        )}
        <span className="spacer" />
        {busy && <span className="radar-working">{run?.note}</span>}
        <button
          className="btn btn--tiny"
          disabled={busy}
          onClick={() => void window.api.radar.run()}
        >
          {busy ? 'Reading…' : 'Read now'}
        </button>
        <button className="btn btn--tiny" onClick={() => setModal({ kind: 'settings' })}>
          Settings
        </button>
      </div>

      <div className="radar-body">
        {/*
          The setup instructions lead only when there is nothing else to show.
          Once a digest exists it is what the panel is for, and a missing
          credential becomes a footnote rather than the headline.
        */}
        {hasCreds === false && digest && (
          <div className="radar-error">
            Reddit credentials are missing, so this cannot refresh. Add an app under Settings →
            Radar.
          </div>
        )}

        {hasCreds === false && !digest && (
          <div className="radar-setup">
            <h3>The radar needs a Reddit app first</h3>
            <p className="muted">
              Reddit stopped serving its JSON to anonymous clients — every endpoint answers 403 —
              so reading it now needs an app of your own. It takes two minutes and costs nothing.
            </p>
            <ol className="radar-steps">
              <li>
                Open <code>reddit.com/prefs/apps</code> and press <b>create another app…</b>
              </li>
              <li>
                Pick <b>script</b>, name it anything, and put{' '}
                <code>http://localhost</code> in the redirect field — nothing will use it.
              </li>
              <li>
                Copy the id under the app name and the <b>secret</b> beside it into Settings →
                Radar.
              </li>
            </ol>
            <button className="btn btn--primary" onClick={() => setModal({ kind: 'settings' })}>
              Open Settings
            </button>
          </div>
        )}

        {hasCreds !== false && !digest && !busy && (
          <div className="radar-empty">
            <div className="radar-mark">📡</div>
            <p>No reading yet.</p>
            <p className="muted">
              It runs once a day on its own. <b>Read now</b> does it immediately.
            </p>
          </div>
        )}

        {run?.status === 'failed' && (
          <div className="radar-error">{run.error ?? 'The reading failed.'}</div>
        )}

        {digest && (
          <>
            <div className="radar-head">
              <h2>{whenReadable(digest.generatedAt)}</h2>
              {digest.summary && <p className="radar-summary">{digest.summary}</p>}
              <p className="radar-provenance">
                {digest.candidates} posts read of {digest.postsConsidered} collected across{' '}
                {digest.subreddits.length} subreddits
                {digest.errors.length > 0 && ` · ${digest.errors.length} could not be reached`}
              </p>
            </div>

            {digest.signals.length > 0 && (
              <section className="radar-section">
                <h3 className="radar-section-title">Worth borrowing</h3>
                {digest.signals.map((s, i) => (
                  <article className="signal" key={s.url || i}>
                    <div className="signal-rank">{i + 1}</div>
                    <div className="signal-main">
                      <h4 className="signal-title">{s.title}</h4>
                      <p className="signal-why">{s.why}</p>
                      {s.takeaway && (
                        <p className="signal-takeaway">
                          <span className="signal-takeaway-label">How you could use it</span>
                          {s.takeaway}
                        </p>
                      )}
                      <div className="signal-foot">
                        <span className="signal-meta">
                          r/{s.subreddit} · {s.ups.toLocaleString()} upvotes · {s.comments} comments
                        </span>
                        <span className="spacer" />
                        <button
                          className="btn btn--tiny"
                          onClick={() => keep(s.title, `${s.why}\n\n${s.takeaway}\n\n${s.url}`)}
                        >
                          Keep as idea
                        </button>
                        {s.url && (
                          <button
                            className="btn btn--tiny"
                            onClick={() => window.open(s.url, '_blank')}
                          >
                            Read
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </section>
            )}

            {digest.trends.length > 0 && (
              <section className="radar-section">
                <h3 className="radar-section-title">Patterns underneath</h3>
                {digest.trends.map((t, i) => (
                  <div className={`trend trend--${t.direction}`} key={i}>
                    <span className="trend-mark">{DIRECTION_MARK[t.direction] ?? '→'}</span>
                    <div>
                      <div className="trend-theme">{t.theme}</div>
                      <div className="trend-evidence">{t.evidence}</div>
                      {t.sources?.length > 0 && (
                        <div className="trend-sources">
                          {t.sources.map((url, n) => (
                            <button
                              key={url}
                              className="trend-source"
                              title={url}
                              onClick={() => window.open(url, '_blank')}
                            >
                              post {n + 1}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </section>
            )}

            {digest.pool?.length > 0 && (
              <section className="radar-section">
                <button className="radar-toggle" onClick={() => setShowPool((v) => !v)}>
                  {showPool ? 'Hide' : 'Show'} everything it read ({digest.pool.length})
                </button>
                {showPool && (
                  <div className="pool">
                    {digest.pool.map((p) => (
                      <button
                        className="pool-row"
                        key={p.url}
                        onClick={() => window.open(p.url, '_blank')}
                        title={p.url}
                      >
                        <span className="pool-title">{p.title}</span>
                        <span className="pool-meta">
                          r/{p.subreddit} · {p.ups.toLocaleString()} · {p.comments}💬
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            {digest.ideas.length > 0 && (
              <section className="radar-section">
                <h3 className="radar-section-title">Worth trying</h3>
                {digest.ideas.map((idea, i) => (
                  <div className="radar-idea" key={i}>
                    <div className="radar-idea-main">
                      <div className="radar-idea-text">{idea.idea}</div>
                      <div className="radar-idea-why">{idea.rationale}</div>
                    </div>
                    <button
                      className="btn btn--tiny"
                      onClick={() => keep(idea.idea, `${idea.rationale}\n\nFrom the radar, ${digest.date}.`)}
                    >
                      Keep
                    </button>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}
