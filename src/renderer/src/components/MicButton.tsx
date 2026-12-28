import { toggleDictation, useVoice } from '../lib/voice'

export function MicButton({
  terminalId,
  disabled,
  into = 'this terminal'
}: {
  /** The terminal, or a registered text box, to dictate into. */
  terminalId: string
  disabled: boolean
  into?: string
}): JSX.Element {
  const phase = useVoice((s) => (s.target === terminalId ? s.phase : 'idle'))
  const level = useVoice((s) => (s.target === terminalId ? s.level : 0))
  const elsewhere = useVoice((s) => s.phase !== 'idle' && s.target !== terminalId)
  const error = useVoice((s) => s.error)

  const title =
    phase === 'recording'
      ? 'Listening. Press again to type what you said (Ctrl+Shift+M), or Esc to discard it.'
      : phase === 'transcribing'
        ? 'Writing it down…'
        : (error ?? `Dictate into ${into} (Ctrl+Shift+M)`)

  return (
    <button
      className={`term-tool mic mic--${phase}${error && phase === 'idle' ? ' mic--error' : ''}`}
      style={{ ['--level' as string]: level }}
      disabled={disabled || elsewhere || phase === 'transcribing'}
      aria-label={phase === 'recording' ? 'Stop dictating' : 'Dictate'}
      title={title}
      onClick={() => toggleDictation(terminalId)}
    >
      {phase === 'transcribing' ? '…' : '🎙'}
    </button>
  )
}
