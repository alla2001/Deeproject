import { useEffect, useMemo, useState } from 'react'
import type { IDockviewPanelProps } from 'dockview'
import type { TeamChat, TeamChatEntry } from '@shared/types'
import { sameProject } from '@shared/teamMatch'
import { useStore } from '../state'
import { continueTeamChat } from '../lib/actions'
import { ago, describeActivity, lastPrompt, useTeam } from '../lib/team'
import { RojoHold } from './TeamStrip'

export function TeamPanel(_props: IDockviewPanelProps): JSX.Element {
  const team = useTeam()
  const [reading, setReading] = useState<TeamChat | null>(null)
  if (team.status === 'off') return <Setup error={team.error} />
  if (reading) return <ChatReader chat={reading} onBack={() => setReading(null)} />
  return <Overview onRead={setReading} />
}

function Setup({ error }: { error: string | null }): JSX.Element {
  const [invite, setInvite] = useState('')
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(error)

  async function attempt(action: () => Promise<{ ok: boolean; error?: string }>): Promise<void> {
    setBusy(true)
    setNote(null)
    const result = await action()
    setBusy(false)
    if (!result.ok) setNote(result.error ?? 'That did not work.')
  }

  return (
    <div className="radar team">
      <div className="radar-body">
        <div className="radar-setup" onKeyDown={(e) => e.stopPropagation()}>
          <h3>Work on projects together</h3>
          <p className="muted">
            See who has a project open, what their Claude is working on and whether their Rojo is connected, and pick up
            their chats with the full history. Nothing is visible until you share a project, and everything is encrypted
            before it leaves this PC.
          </p>
          {note && <div className="notion-error">{note}</div>}

          <h4>Join with an invite code</h4>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              void attempt(() => window.api.team.join(invite))
            }}
          >
            <input className="mono" placeholder="dpteam1.…" value={invite} onChange={(e) => setInvite(e.target.value)} />
            <button className="btn btn--primary" type="submit" disabled={busy || !invite.trim()}>
              Join team
            </button>
          </form>

          <h4>Or start a team</h4>
          <p className="muted">
            This needs a relay: a small server that passes messages between your PCs. The <code>relay</code> folder of
            this repository has one ready for Docker.
          </p>
          <form
            className="team-create"
            onSubmit={(e) => {
              e.preventDefault()
              void attempt(() => window.api.team.create(url, key))
            }}
          >
            <input placeholder="Relay address, e.g. relay.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
            <input
              type="password"
              autoComplete="off"
              placeholder="Relay access key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button className="btn" type="submit" disabled={busy || !url.trim()}>
              Create team
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}

const STATUS: Record<string, string> = { connecting: 'Connecting…', online: 'Connected', offline: 'Offline, retrying' }

function Overview({ onRead }: { onRead: (chat: TeamChat) => void }): JSX.Element {
  const team = useTeam()
  const projects = useStore((s) => s.projects)
  const setModal = useStore((s) => s.setModal)
  const [copied, setCopied] = useState(false)
  const [filter, setFilter] = useState('all')
  const shared = projects.filter((p) => p.team.shared)

  const chats = useMemo(
    () =>
      team.chats.filter(
        (c) => !c.mine && (filter === 'all' || sameProject(c.keys, team.keysByProject[filter] ?? []))
      ),
    [team.chats, team.keysByProject, filter]
  )

  async function copyInvite(): Promise<void> {
    const code = await window.api.team.invite()
    if (!code) return
    await window.api.sys.writeClipboard(code)
    setCopied(true)
  }

  async function leave(): Promise<void> {
    const ok = await window.api.dialog.confirm({
      title: 'Leave team',
      message: 'Leave this team?',
      detail: 'Your shared chats are removed from the relay. You need an invite code to come back.',
      confirmLabel: 'Leave'
    })
    if (ok) await window.api.team.leave()
  }

  return (
    <div className="radar team">
      <div className="radar-bar">
        <span className="radar-title">Team</span>
        <span className={`team-status team-status--${team.status}`}>{STATUS[team.status]}</span>
        <span className="spacer" />
        <button
          className="btn btn--tiny"
          onClick={() => void copyInvite()}
          title="Anyone with this code can join and read what the team shares. Send it privately."
        >
          {copied ? 'Invite code copied' : 'Copy invite code'}
        </button>
        <button className="btn btn--tiny" onClick={() => setModal({ kind: 'settings', page: 'team' })}>
          Settings
        </button>
        <button className="btn btn--tiny" onClick={() => void leave()}>
          Leave
        </button>
      </div>
      <div className="radar-body">
        {team.error && <div className="notion-error">{team.error}</div>}

        <h3 className="team-heading">People</h3>
        {team.members.length === 0 && <p className="muted">Nobody else is here yet. Send a teammate the invite code.</p>}
        {team.members.map((member) => (
          <div className="team-member" key={member.id}>
            <div className="team-member-name">
              <span className={`dot dot--${member.online ? 'running' : 'stopped'}`} />
              <b>{member.name}</b>
              <span className="muted">{member.online ? 'online' : `last seen ${ago(member.lastSeen)}`}</span>
            </div>
            {member.online && member.projects.length === 0 && <p className="muted">Not sharing any projects.</p>}
            {member.projects.map((project) => {
              const prompt = lastPrompt(project)
              return (
                <div className="team-project" key={project.keys.join()}>
                  <div className="team-project-head">
                    <b>{project.name}</b>
                    <span className={project.sessions.some((s) => s.working) ? 'team-working' : 'muted'}>
                      {describeActivity(project)}
                    </span>
                    <RojoHold who={{ member, project }} />
                  </div>
                  {prompt && (
                    <p className="team-prompt">
                      {prompt.text} <span className="muted">{ago(prompt.at)}</span>
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        ))}

        <div className="team-heading-row">
          <h3 className="team-heading">Their Claude chats</h3>
          {shared.length > 0 && (
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter chats by project">
              <option value="all">All projects</option>
              {shared.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {chats.length === 0 && <p className="muted">No shared chats yet.</p>}
        {chats.map((chat) => (
          <button className="team-chat" key={chat.id} onClick={() => onRead(chat)}>
            <b>{chat.title}</b>
            <span className="muted">
              {chat.memberName} · {chat.project} · {ago(chat.updatedAt)}
            </span>
            {chat.lastPrompt && <span className="team-chat-prompt">{chat.lastPrompt}</span>}
          </button>
        ))}

        <h3 className="team-heading">What you share</h3>
        {shared.length === 0 ? (
          <p className="muted">
            Nothing yet. Right-click a project in the sidebar and choose “Share with team”.
          </p>
        ) : (
          <p>
            {shared.map((p) => (
              <button key={p.id} className="team-shared" onClick={() => setModal({ kind: 'project', projectId: p.id, tab: 'team' })}>
                {p.emoji} {p.name}
              </button>
            ))}
          </p>
        )}
      </div>
    </div>
  )
}

function ChatReader({ chat, onBack }: { chat: TeamChat; onBack: () => void }): JSX.Element {
  const keysByProject = useTeam((s) => s.keysByProject)
  const projects = useStore((s) => s.projects)
  const matching = useMemo(
    () => projects.filter((p) => sameProject(keysByProject[p.id] ?? [], chat.keys)),
    [projects, keysByProject, chat.keys]
  )
  const [entries, setEntries] = useState<TeamChatEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Read again as the conversation grows.
  useEffect(() => {
    let current = true
    void window.api.team.readChat(chat.id).then((result) => {
      if (!current) return
      setEntries(result.entries)
      setError(result.ok ? null : (result.error ?? 'The chat could not be opened.'))
    })
    return () => {
      current = false
    }
  }, [chat.id])

  async function resume(projectId: string): Promise<void> {
    setBusy(true)
    const problem = await continueTeamChat(chat, projectId)
    setBusy(false)
    setError(problem)
  }

  return (
    <div className="radar team">
      <div className="radar-bar">
        <button className="btn btn--tiny" onClick={onBack}>
          ← Team
        </button>
        <span className="radar-title">{chat.title}</span>
        <span className="muted">
          {chat.memberName}, {ago(chat.updatedAt)}
        </span>
        <span className="spacer" />
        {matching.length === 0 ? (
          <span className="muted">Add {chat.project} here to continue this chat</span>
        ) : (
          matching.slice(0, 3).map((p) => (
            <button
              key={p.id}
              className="btn btn--tiny btn--primary"
              disabled={busy}
              title="Opens your own copy in Claude with everything said so far. Theirs is not changed."
              onClick={() => void resume(p.id)}
            >
              {matching.length === 1 ? 'Continue in Claude' : `Continue in ${p.name}`}
            </button>
          ))
        )}
      </div>
      <div className="radar-body team-log">
        {error && <div className="notion-error">{error}</div>}
        {!entries && <p className="muted">Opening…</p>}
        {entries?.map((entry, i) => (
          <div key={i} className={`team-entry team-entry--${entry.role}`}>
            {entry.role === 'user' && <span className="team-entry-who">{chat.memberName}</span>}
            {entry.text}
          </div>
        ))}
      </div>
    </div>
  )
}
