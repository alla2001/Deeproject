import { useEffect, useState } from 'react'
import { useStore } from '../state'
import { openTeamPanel } from '../lib/actions'
import { useTeam } from '../lib/team'
import { useVoice } from '../lib/voice'
import { Field } from './ui'

export function TeamSettings(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const setModal = useStore((s) => s.setModal)
  const team = useTeam()
  return (
    <>
      <h3 className="section">Team</h3>
      <Field label="Your name" hint="what teammates see; empty uses your Windows name">
        <input
          value={settings.teamName}
          onChange={(e) => update({ teamName: e.target.value }, false)}
          onBlur={() => update({}, true)}
        />
      </Field>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={settings.teamAllowRojoStop}
          onChange={(e) => update({ teamAllowRojoStop: e.target.checked })}
        />
        let teammates disconnect my Rojo
      </label>
      <p className="muted">
        Only one person can sync a place at a time. With this on, a teammate can stop the Rojo server you left running in a
        project you share, and you get a notification.
      </p>
      <p className="muted">{team.relay ? `Connected through ${team.relay}.` : 'You are not in a team.'}</p>
      <button
        className="btn"
        onClick={() => {
          setModal(null)
          openTeamPanel()
        }}
      >
        {team.relay ? 'Open team panel' : 'Set up a team'}
      </button>
    </>
  )
}

/** The Team tab of a project: the one switch that makes it visible to others. */
export function ProjectTeamSettings({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const update = useStore((s) => s.updateProject)
  const setModal = useStore((s) => s.setModal)
  const team = useTeam()
  if (!project) return null
  const keys = team.keysByProject[projectId] ?? []

  return (
    <>
      <h3 className="section">Share with your team</h3>
      {team.status === 'off' && (
        <p className="warn-note">
          You are not in a team yet.{' '}
          <button
            className="btn btn--tiny"
            onClick={() => {
              setModal(null)
              openTeamPanel()
            }}
          >
            Set one up
          </button>
        </p>
      )}
      <label className="checkbox">
        <input
          type="checkbox"
          checked={project.team.shared}
          onChange={(e) => update(projectId, { team: { ...project.team, shared: e.target.checked } })}
        />
        share this project
      </label>
      <p className="muted">
        Teammates then see when you have it open, whether a prompt is running and what the prompt says, and whether Rojo is
        connected. Its Claude chats from the last 30 days, up to 20 of them, are shared in full, including the file contents
        and command output in them. Recognisable API keys are blanked out first, but anything else you pasted is not. Turning
        this off removes the chats from the relay.
      </p>
      <Field label="Team key" hint="only if a teammate’s copy is not recognised as the same project">
        <input
          value={project.team.key ?? ''}
          placeholder="the same word on both PCs"
          onChange={(e) => update(projectId, { team: { ...project.team, key: e.target.value || null } })}
        />
      </Field>
      {keys.length > 0 && (
        <p className="muted">
          Recognised by <code>{keys[0].slice(keys[0].indexOf(':') + 1)}</code>
        </p>
      )}
    </>
  )
}

export function VoiceSettings(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const engine = useVoice((s) => s.engine)
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])

  useEffect(() => {
    const load = (): void =>
      void navigator.mediaDevices
        .enumerateDevices()
        .then((all) => setMics(all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')))
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => navigator.mediaDevices.removeEventListener('devicechange', load)
  }, [])

  return (
    <>
      <h3 className="section">Dictation</h3>
      <p className="muted">
        Press the microphone above a terminal, or <kbd>Ctrl+Shift+M</kbd>, talk, and press it again. Your words are typed into
        that terminal. It uses the same Parakeet speech model as Handy, on this PC; no audio leaves it.
      </p>
      {engine.error && <div className="notion-error">{engine.error}</div>}
      {engine.downloading !== null ? (
        <div className="row">
          <progress value={engine.downloading} /> {Math.round(engine.downloading * 100)}%
          <button className="btn btn--tiny" onClick={() => window.api.voice.cancelDownload()}>
            Cancel
          </button>
        </div>
      ) : engine.model ? (
        <p>{engine.model === 'handy' ? 'Ready, using the model Handy already installed.' : 'Ready.'}</p>
      ) : (
        <button className="btn btn--primary" onClick={() => void window.api.voice.download()}>
          Download the speech model (670 MB)
        </button>
      )}
      <Field label="Microphone">
        <select value={settings.voiceMicId ?? ''} onChange={(e) => update({ voiceMicId: e.target.value || null })}>
          <option value="">Windows default</option>
          {mics.map((m) => (
            <option key={m.deviceId} value={m.deviceId}>
              {m.label || 'Microphone'}
            </option>
          ))}
        </select>
      </Field>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={settings.voiceAutoSend}
          onChange={(e) => update({ voiceAutoSend: e.target.checked })}
        />
        press Enter for me afterwards
      </label>
    </>
  )
}
