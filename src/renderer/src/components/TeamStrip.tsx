import { useMemo, useState } from 'react'
import { openTeamPanel } from '../lib/actions'
import { ago, colleaguesOn, describeActivity, isPresent, lastPrompt, useTeam, type Colleague } from '../lib/team'

export function RojoHold({ who }: { who: Colleague }): JSX.Element | null {
  const { member, project } = who
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!project.rojo) return null

  async function disconnect(): Promise<void> {
    const ok = await window.api.dialog.confirm({
      title: 'Disconnect Rojo',
      message: `Stop ${member.name}’s Rojo server for ${project.name}?`,
      detail: 'Their Studio stops syncing until they start it again. They get a notification saying you did it.',
      confirmLabel: 'Disconnect'
    })
    if (!ok) return
    setBusy(true)
    const result = await window.api.team.stopRojo(member.id, project.keys)
    setBusy(false)
    setError(result.ok ? null : (result.error ?? 'It could not be stopped.'))
  }

  return (
    <span className="rojo-hold">
      <span className={`rojo-hold-state${project.rojo.studioConnected ? ' rojo-hold-state--on' : ''}`}>
        {project.rojo.studioConnected ? 'Rojo connected to Studio' : 'Rojo running, Studio not connected'}
      </span>
      {member.allowRojoStop ? (
        <button className="btn btn--tiny" disabled={busy} onClick={() => void disconnect()}>
          {busy ? 'Disconnecting…' : 'Disconnect'}
        </button>
      ) : (
        <span className="muted">they have remote disconnect off</span>
      )}
      {error && <span className="game-error">{error}</span>}
    </span>
  )
}

/** Who else is in this project, above the terminal you are working in. */
export function TeamStrip({ projectId }: { projectId: string }): JSX.Element | null {
  const team = useTeam()
  const here = useMemo(() => colleaguesOn(team, projectId).filter(isPresent), [team, projectId])
  if (here.length === 0) return null

  return (
    <div className="team-strip">
      {here.map((who) => {
        const prompt = lastPrompt(who.project)
        const working = who.project.sessions.some((s) => s.working)
        return (
          <div className="team-strip-row" key={who.member.id + who.project.name}>
            <button className="team-strip-who" onClick={() => openTeamPanel()} title="Open the team panel">
              <span className={`dot dot--${working ? 'working' : 'running'}`} />
              <b>{who.member.name}</b> {describeActivity(who.project)}
            </button>
            {prompt && (
              <span className="team-strip-prompt" title={prompt.text}>
                “{prompt.text}” <i>{ago(prompt.at)}</i>
              </span>
            )}
            <RojoHold who={who} />
          </div>
        )
      })}
    </div>
  )
}
