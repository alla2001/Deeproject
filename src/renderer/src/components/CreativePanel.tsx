import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { CreativeDelivery, CreativeItem } from '@shared/types'
import { openQuestions, sendAnswers, setDraft, useCreative } from '../lib/creative'
import { matches, SHORTCUTS } from '../lib/keys'
import { registerDictationBox, toggleDictation } from '../lib/voice'
import { MicButton } from './MicButton'

const ON_ITS_WAY: Record<CreativeDelivery, string> = {
  now: 'Sending your answers to Claude…',
  'when-done': 'Saved. Claude gets your answers as soon as it finishes what it is doing.',
  'next-message': 'Saved. Claude gets your answers with the next message sent in this session.'
}

export function DecisionsButton({ projectId, terminalId }: { projectId: string; terminalId: string }): JSX.Element {
  const waiting = useCreative((s) => openQuestions(s.items[projectId]).length)
  const showing = useCreative((s) => s.history[terminalId] === true)
  const put = useCreative((s) => s.later[projectId] === true)
  return (
    <button
      className={`tool${showing ? ' tool--on' : ''}`}
      title="Claude’s creative questions, and what you have decided"
      onClick={() =>
        useCreative.setState((s) => ({
          history: { ...s.history, [terminalId]: !showing },
          later: { ...s.later, [projectId]: showing ? put : false }
        }))
      }
    >
      Decisions{waiting > 0 ? ` (${waiting})` : ''}
    </button>
  )
}

/** Claude's questions for the developer, answered inside the session that asked. */
export function CreativePanel({ projectId, terminalId }: { projectId: string; terminalId: string }): JSX.Element | null {
  const open = useCreative(useShallow((s) => openQuestions(s.items[projectId])))
  const past = useCreative(useShallow((s) => (s.items[projectId] ?? []).filter((i) => i.status !== 'open')))
  const later = useCreative((s) => s.later[projectId] === true)
  const history = useCreative((s) => s.history[terminalId] === true)
  // Said only until the session has really been handed them.
  const undelivered = past.some((i) => i.terminalId === terminalId && !i.deliveredAt)
  const how = useCreative((s) => s.sent[terminalId]) ?? 'next-message'
  const onItsWay = undelivered ? ON_ITS_WAY[how] : null
  const drafts = useCreative((s) => s.drafts)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const ready = open.filter((i) => drafts[i.id]?.trim())
  const asking = open.length > 0 && !later

  async function send(answers: { id: string; answer: string | null }[]): Promise<void> {
    if (answers.length === 0 || busy) return
    setBusy(true)
    try {
      await sendAnswers(projectId, terminalId, answers)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const sendReady = (): Promise<void> => send(ready.map((i) => ({ id: i.id, answer: drafts[i.id] })))

  if (!asking && !history) {
    if (open.length === 0 && !onItsWay) return null
    return (
      <div className="ask-strip">
        {open.length > 0 ? (
          <>
            <span>
              {open.length === 1 ? 'Claude has a question for you' : `Claude has ${open.length} questions for you`}
            </span>
            <button
              className="btn btn--tiny btn--primary"
              onClick={() => useCreative.setState((s) => ({ later: { ...s.later, [projectId]: false } }))}
            >
              Answer
            </button>
          </>
        ) : (
          <span role="status">{onItsWay}</span>
        )}
      </div>
    )
  }

  return (
    <section className="ask" aria-label="Creative decisions">
      <header className="ask-head">
        <h3>
          {asking
            ? open.length === 1
              ? 'Claude has a question for you'
              : `Claude has ${open.length} questions for you`
            : 'What you have decided'}
        </h3>
        <button
          className="btn btn--tiny"
          onClick={() =>
            useCreative.setState((s) => ({
              later: { ...s.later, [projectId]: open.length > 0 },
              history: { ...s.history, [terminalId]: false }
            }))
          }
        >
          {asking ? 'Later' : 'Close'}
        </button>
      </header>

      <div className="ask-body">
        {asking &&
          open.map((item) => (
            <Question
              key={item.id}
              item={item}
              terminalId={terminalId}
              draft={drafts[item.id] ?? ''}
              onSkip={() => void send([{ id: item.id, answer: null }])}
              onSend={() => void sendReady()}
            />
          ))}
        {history && <History items={past} heading={asking} />}
      </div>

      {(asking || error) && (
        <footer className="ask-foot">
          <span className={error ? 'ask-error' : 'ask-note'} role="status">
            {error ?? onItsWay ?? 'Answer the ones you want; the rest stay here.'}
          </span>
          <button className="btn btn--primary" disabled={ready.length === 0 || busy} onClick={() => void sendReady()}>
            {ready.length > 1 ? `Send ${ready.length} answers` : 'Send answer'}
          </button>
        </footer>
      )}
    </section>
  )
}

function Question({
  item,
  terminalId,
  draft,
  onSkip,
  onSend
}: {
  item: CreativeItem
  terminalId: string
  draft: string
  onSkip: () => void
  onSend: () => void
}): JSX.Element {
  const [revealed, setRevealed] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  // The same question can be on show in two sessions; each has its own box.
  const target = `answer:${terminalId}:${item.id}`
  const hasIdeas = Boolean(item.ideas?.length || item.recommendation)

  useEffect(
    () =>
      registerDictationBox(target, (text) => {
        const now = useCreative.getState().drafts[item.id]?.trimEnd() ?? ''
        setDraft(item.id, now ? `${now} ${text}` : text)
        box.current?.focus()
      }),
    [target, item.id]
  )

  return (
    <article className="ask-item">
      <h4>{item.title}</h4>
      <p className="ask-question">{item.question}</p>
      {item.why && <p className="ask-detail">{item.why}</p>}
      {item.evidence && (
        <p className="ask-detail">
          <b>What we know:</b> {item.evidence}
        </p>
      )}
      {item.blocks && (
        <p className="ask-detail">
          <b>Waiting on this:</b> {item.blocks}
        </p>
      )}
      {item.images && item.images.length > 0 && (
        <div className="ask-images">
          {item.images.map((path) => (
            <button key={path} title={path} onClick={() => void window.api.sys.reveal(path)}>
              <img src={window.api.sys.mediaUrl(path)} alt={path.split(/[\\/]/).pop()} />
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={box}
        rows={3}
        value={draft}
        aria-label={`Your answer: ${item.title}`}
        placeholder="Your answer, in your own words"
        onChange={(e) => setDraft(item.id, e.target.value)}
        onKeyDown={(e) => {
          if (matches(e.nativeEvent, SHORTCUTS.dictate)) {
            // Otherwise the terminal behind this box would take it.
            e.preventDefault()
            e.stopPropagation()
            toggleDictation(target)
          } else if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault()
            onSend()
          }
        }}
      />
      <div className="ask-actions">
        <MicButton terminalId={target} disabled={false} into="this answer" />
        {hasIdeas && !revealed && (
          <button
            className="btn btn--tiny"
            disabled={!draft.trim()}
            title={draft.trim() ? undefined : 'Write your own idea first, then compare'}
            onClick={() => setRevealed(true)}
          >
            Show Claude’s ideas
          </button>
        )}
        <span className="term-toolbar-spacer" />
        <button className="btn btn--tiny" onClick={onSkip}>
          Skip
        </button>
      </div>
      {revealed && (
        <div className="ask-ideas">
          {item.ideas && item.ideas.length > 0 && (
            <ul>
              {item.ideas.map((idea) => (
                <li key={idea}>{idea}</li>
              ))}
            </ul>
          )}
          {item.recommendation && (
            <p>
              <b>Claude would go with:</b> {item.recommendation}
            </p>
          )}
        </div>
      )}
    </article>
  )
}

function History({ items, heading }: { items: CreativeItem[]; heading: boolean }): JSX.Element {
  const newest = [...items].sort((a, b) => (b.answeredAt ?? 0) - (a.answeredAt ?? 0))
  return (
    <>
      {heading && <h4 className="ask-divider">What you have decided</h4>}
      {newest.length === 0 && <p className="ask-detail">Nothing yet. Your answers are kept here.</p>}
      {newest.map((item) => (
        <article key={item.id} className="ask-item ask-item--past">
          <h4>
            {item.title}
            {item.answeredAt ? <time>{new Date(item.answeredAt).toLocaleDateString()}</time> : null}
          </h4>
          <p className="ask-question">{item.status === 'skipped' ? 'Skipped' : item.answer}</p>
          {(['reasoning', 'player_experience', 'alternatives', 'expected', 'result'] as const).map(
            (key) =>
              item[key] && (
                <p key={key} className="ask-detail">
                  <b>{LABELS[key]}:</b> {item[key]}
                </p>
              )
          )}
          {item.earlier?.map((e) => (
            <p key={e.until} className="ask-detail">
              <b>Before {new Date(e.until).toLocaleDateString()}:</b> {e.answer}
              {e.whyChanged && ` (changed: ${e.whyChanged})`}
            </p>
          ))}
        </article>
      ))}
    </>
  )
}

const LABELS = {
  reasoning: 'Why',
  player_experience: 'For the player',
  alternatives: 'Instead of',
  expected: 'Expected',
  result: 'What happened'
}
