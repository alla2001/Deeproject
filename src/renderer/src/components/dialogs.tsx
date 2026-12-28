import { useEffect, useMemo, useState } from 'react'
import type { ArmaStatus, RobloxUploadResult } from '@shared/types'
import { DEFAULT_RADAR_BRIEF, DEFAULT_TRIAGE_PROMPT } from '@shared/defaults'
import { useStore } from '../state'
import { BackgroundPicker, ColorPicker, EmojiPicker, Field, Modal } from './ui'
import { TerminalThemeChoice, ThemeSettings } from './ThemePicker'
import { ProjectTeamSettings, TeamSettings, VoiceSettings } from './TeamVoiceSettings'
import {
  openDiscordPanel,
  openNotionPanel,
  openRojoPanel,
  restartTerminal,
  startRojo,
  stopRojo
} from '../lib/actions'

type ProjectTab = 'look' | 'rojo' | 'roblox' | 'notion' | 'discord' | 'triage' | 'team'

export function ProjectDialog({
  projectId,
  initialTab = 'look'
}: {
  projectId: string
  initialTab?: ProjectTab
}): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const allTerminals = useStore((s) => s.terminals)
  const terminals = useMemo(
    () => allTerminals.filter((t) => t.projectId === projectId),
    [allTerminals, projectId]
  )
  const update = useStore((s) => s.updateProject)
  const updateTerminal = useStore((s) => s.updateTerminal)
  const close = useStore((s) => s.setModal)
  const [tab, setTab] = useState<ProjectTab>(initialTab)

  if (!project) return null

  /** Copy the project's look onto every terminal that belongs to it. */
  function applyToTerminals(): void {
    if (!project) return
    for (const t of terminals) {
      updateTerminal(t.id, {
        color: project.color,
        emoji: project.emoji,
        backgroundImage: project.backgroundImage,
        backgroundOpacity: project.backgroundOpacity,
        backgroundBlur: project.backgroundBlur
      })
    }
  }

  const tabs: { id: ProjectTab; label: string }[] = [
    { id: 'look', label: 'Look' },
    { id: 'rojo', label: 'Rojo' },
    { id: 'roblox', label: 'Roblox' },
    { id: 'notion', label: 'Tasks' },
    { id: 'discord', label: 'Reports' },
    { id: 'triage', label: 'Triage' },
    { id: 'team', label: 'Team' }
  ]

  return (
    <Modal title={project.name} onClose={() => close(null)} wide>
      <div className="tabstrip">
        {tabs.map((t) => (
          <button
            key={t.id}
            className={`tabstrip-btn${tab === t.id ? ' tabstrip-btn--on' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'look' && (
        <>
          <Field label="Name">
            <input
              value={project.name}
              onChange={(e) => update(project.id, { name: e.target.value })}
            />
          </Field>

          <Field label="Folder">
            <div className="row">
              <input value={project.path} readOnly className="mono" />
              <button className="btn" onClick={() => void window.api.sys.reveal(project.path)}>
                Reveal
              </button>
            </div>
          </Field>

          <Field label="Accent colour">
            <ColorPicker value={project.color} onChange={(color) => update(project.id, { color })} />
          </Field>

          <Field label="Emoji">
            <EmojiPicker value={project.emoji} onChange={(emoji) => update(project.id, { emoji })} />
          </Field>

          <Field label="Background image" hint="inherited by new terminals">
            <BackgroundPicker
              image={project.backgroundImage}
              opacity={project.backgroundOpacity}
              blur={project.backgroundBlur}
              onChange={(patch) => update(project.id, patch)}
            />
          </Field>

          <div className="row">
            <button className="btn" onClick={applyToTerminals} disabled={terminals.length === 0}>
              Apply look to {terminals.length} existing terminal(s)
            </button>
          </div>
        </>
      )}

      {tab === 'rojo' && <RojoSettings projectId={projectId} />}
      {tab === 'roblox' && <RobloxSettings projectId={projectId} />}
      {tab === 'notion' && <NotionSettings projectId={projectId} />}
      {tab === 'discord' && <DiscordSettings projectId={projectId} />}
      {tab === 'triage' && <TriageSettings projectId={projectId} />}
      {tab === 'team' && <ProjectTeamSettings projectId={projectId} />}
    </Modal>
  )
}

/**
 * The standing agent. Everything here decides what runs unattended in this
 * project's folder, so the screen says plainly what each switch hands over.
 */
function TriageSettings({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const update = useStore((s) => s.updateTriage)
  const notionSet = useStore((s) => s.notionTokenSet)
  const discordSet = useStore((s) => s.discordTokenSet)
  if (!project) return null

  const t = project.triage
  const missing: string[] = []
  if (!discordSet || !project.discord.channel) missing.push('a linked Discord forum')
  if (!notionSet || !project.notion.target) missing.push('a linked Notion board')

  return (
    <>
      <h3 className="section">Triage new bug reports</h3>
      <p className="muted">
        When a report appears in this project&rsquo;s forum, Deeproject runs one non-interactive
        Claude in <code>{project.path}</code> with this project&rsquo;s tools attached. It reads the
        report, searches the code for what would cause it, and files a task with what it found. You
        get a notification when there is something to read.
      </p>

      {missing.length > 0 && (
        <p className="warn-note">
          Needs {missing.join(' and ')} before it can do anything. Set those up on the Reports and
          Tasks tabs.
        </p>
      )}

      <label className="checkbox">
        <input
          type="checkbox"
          checked={t.enabled}
          disabled={missing.length > 0}
          onChange={(e) => update(projectId, { enabled: e.target.checked })}
        />
        watch this forum and triage what arrives
      </label>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={t.draft}
          onChange={(e) => update(projectId, { draft: e.target.checked })}
        />
        draft only — never write to Discord
      </label>
      <p className="muted">
        With this on, the run is served a tool set with the Discord write tools removed: it can read
        the forum and write to the board, and that is all. Filing a task is something you review
        before anyone else sees it. Replying to the people who reported the bug is not, and it is
        not a thing to hand to a timer. Turning it off lets the agent tag and reply on its own.
      </p>

      <Field label="Check every" hint={`${t.intervalMinutes} min`}>
        <input
          type="range"
          min={5}
          max={120}
          step={5}
          value={t.intervalMinutes}
          onChange={(e) => update(projectId, { intervalMinutes: Number(e.target.value) }, false)}
          onMouseUp={() => update(projectId, {}, true)}
        />
      </Field>

      <Field label="Command">
        <input
          value={t.command}
          spellCheck={false}
          onChange={(e) => update(projectId, { command: e.target.value }, false)}
          onBlur={() => update(projectId, {}, true)}
        />
      </Field>
      <p className="muted">
        Must be non-interactive — <code>-p</code> reads the prompt from stdin and prints the answer.
        The permission flag is there because a run that stops to ask for approval while nobody is
        watching has done nothing at all; the cost is that it can edit files in this folder, so
        point it at a project whose history you can read.
      </p>

      <Field label="What to do" stacked>
        <textarea
          className="triage-prompt"
          value={t.prompt}
          spellCheck={false}
          rows={14}
          onChange={(e) => update(projectId, { prompt: e.target.value }, false)}
          onBlur={() => update(projectId, {}, true)}
        />
      </Field>
      <p className="muted">
        <code>{'{id}'}</code> is replaced with the report&rsquo;s id. Worth reading before you turn
        this on — it is the whole behaviour.
      </p>

      <div className="row">
        <button
          className="btn"
          onClick={() => update(projectId, { prompt: DEFAULT_TRIAGE_PROMPT })}
        >
          Reset the prompt
        </button>
        <button
          className="btn"
          title="Forget which reports have been handled, so the next sweep adopts what is there now without triaging it"
          onClick={() => update(projectId, { seen: [] })}
        >
          Forget history ({t.seen.length})
        </button>
      </div>
    </>
  )
}

function DiscordSettings({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const tokenSet = useStore((s) => s.discordTokenSet)
  const updateDiscord = useStore((s) => s.updateDiscord)
  const setModal = useStore((s) => s.setModal)
  const [draft, setDraft] = useState(project?.discord.channel ?? '')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setDraft(project?.discord.channel ?? '')
  }, [project?.discord.channel])

  if (!project) return null

  async function link(): Promise<void> {
    const channel = draft.trim()
    if (!channel) {
      updateDiscord(projectId, { channel: null, channelName: null })
      setNote('Unlinked.')
      return
    }
    setBusy(true)
    const board = await window.api.discord.list(channel, false)
    setBusy(false)
    if (!board.ok) {
      setNote(board.error)
      return
    }
    updateDiscord(projectId, { channel, channelName: board.channelName })
    setNote(`Linked to ${board.channelName ?? 'the forum'} — ${board.posts.length} open post(s).`)
  }

  return (
    <>
      {!tokenSet && (
        <p className="muted">
          No Discord bot token yet.{' '}
          <button className="link-btn" onClick={() => setModal({ kind: 'settings' })}>
            Add one in Settings
          </button>{' '}
          first.
        </p>
      )}

      <Field label="Forum channel" hint="right-click the channel → Copy Link">
        <div className="row">
          <input
            className="mono"
            placeholder="https://discord.com/channels/…  or the channel id"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button className="btn btn--primary" disabled={busy || !tokenSet} onClick={() => void link()}>
            {busy ? 'Checking…' : 'Link'}
          </button>
        </div>
      </Field>

      <p className="muted">
        This must be a <b>forum</b> channel — the kind where each bug report is its own post. The
        bot needs View Channel and Read Message History on it, plus Manage Threads if you want to
        retag or close posts from Deeproject.
      </p>

      {note && <p className="muted">{note}</p>}

      {project.discord.channel && (
        <div className="row">
          <button className="btn" onClick={() => openDiscordPanel(projectId)}>
            Open reports
          </button>
          <button
            className="btn"
            onClick={() => {
              updateDiscord(projectId, { channel: null, channelName: null })
              setDraft('')
              setNote('Unlinked.')
            }}
          >
            Unlink
          </button>
        </div>
      )}
    </>
  )
}

function RojoSettings({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const projects = useStore((s) => s.projects)
  const defaultBinary = useStore((s) => s.settings.rojoBinary)
  const state = useStore((s) => s.rojoStates[projectId])
  const updateRojo = useStore((s) => s.updateRojo)
  const [candidates, setCandidates] = useState<string[]>([])
  const [portNote, setPortNote] = useState<string | null>(null)

  useEffect(() => {
    if (project) void window.api.rojo.projectFiles(project.path).then(setCandidates)
  }, [project?.path])

  if (!project) return null

  const clash = projects.find((p) => p.id !== projectId && p.rojo.port === project.rojo.port)

  return (
    <>
      <Field label="Project file" hint="*.project.json in this folder">
        <div className="row">
          <select
            value={project.rojo.projectFile ?? ''}
            onChange={(e) => updateRojo(projectId, { projectFile: e.target.value || null })}
          >
            <option value="">
              {candidates.length > 0 ? `Auto (${candidates[0]})` : 'Auto — none found'}
            </option>
            {candidates.map((file) => (
              <option key={file} value={file}>
                {file}
              </option>
            ))}
          </select>
          <button
            className="btn"
            onClick={() => void window.api.rojo.projectFiles(project.path).then(setCandidates)}
          >
            Rescan
          </button>
        </div>
      </Field>

      <Field label="Port" hint={clash ? `also used by ${clash.name}` : undefined}>
        <div className="row">
          <input
            type="number"
            min={1024}
            max={65535}
            value={project.rojo.port}
            onChange={(e) => updateRojo(projectId, { port: Number(e.target.value) || 34872 })}
          />
          <button
            className="btn"
            onClick={async () => {
              const free = await window.api.rojo.portFree(project.rojo.port)
              setPortNote(free ? 'Port is free.' : 'Something is already listening on that port.')
              window.setTimeout(() => setPortNote(null), 4000)
            }}
          >
            Test
          </button>
        </div>
      </Field>
      {portNote && <p className="muted">{portNote}</p>}

      <Field label="Rojo executable" hint={`blank uses "${defaultBinary}"`}>
        <input
          className="mono"
          placeholder={defaultBinary}
          value={project.rojo.binary ?? ''}
          onChange={(e) => updateRojo(projectId, { binary: e.target.value || null })}
        />
      </Field>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={project.rojo.autoStart}
          onChange={(e) => updateRojo(projectId, { autoStart: e.target.checked })}
        />
        start this server when Deeproject launches
      </label>

      <div className="row">
        <button className="btn btn--primary" onClick={() => void startRojo(projectId)}>
          Start server
        </button>
        <button className="btn" onClick={() => void stopRojo(projectId)}>
          Stop
        </button>
        <button className="btn" onClick={() => openRojoPanel(projectId)}>
          Show output
        </button>
      </div>

      {state && (
        <p className="muted">
          Status: {state.status}
          {state.pid ? ` · pid ${state.pid}` : ''}
          {state.message ? ` · ${state.message}` : ''}
        </p>
      )}
    </>
  )
}

function RobloxSettings({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const updateRoblox = useStore((s) => s.updateRoblox)
  const [places, setPlaces] = useState<string[]>([])
  const [studio, setStudio] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (project) void window.api.roblox.placeFiles(project.path).then(setPlaces)
  }, [project?.path])

  useEffect(() => {
    void window.api.roblox.studioPath().then(setStudio)
  }, [])

  if (!project) return null

  const usingCloud = Boolean(project.roblox.placeId?.trim())

  async function lookup(): Promise<void> {
    const placeId = project?.roblox.placeId?.trim()
    if (!placeId) return
    setBusy(true)
    const universeId = await window.api.roblox.lookupUniverse(placeId)
    setBusy(false)
    if (universeId === null) {
      setNote(
        `Roblox does not return a universe for place ${placeId}. That happens when the place is ` +
          'private, unpublished or deleted — open it on the Roblox site and paste the experience ' +
          'ID below by hand.'
      )
      return
    }
    updateRoblox(projectId, { universeId: String(universeId) })
    setNote(`Found universe ${universeId}.`)
  }

  async function open(): Promise<void> {
    if (!project) return
    setBusy(true)
    const result = await window.api.roblox.open(project.path, project.roblox, project.id)
    setBusy(false)
    if (result.ok) {
      // Cache whatever the launch had to resolve so the next one is instant.
      if (result.universeId) updateRoblox(projectId, { universeId: String(result.universeId) })
      if (result.placeName) updateRoblox(projectId, { placeName: result.placeName })
      setNote(result.focused ? 'Studio was already open — brought to the front.' : 'Launching Roblox Studio…')
      return
    }
    setNote(result.error ?? 'Could not open Roblox Studio.')
  }

  return (
    <>
      <p className="muted">
        Link a local place file, or a cloud place by ID. A place ID takes priority. Studio needs the
        universe that owns the place as well — Deeproject looks it up automatically for published
        places.
      </p>

      <Field label="Place file" hint=".rbxl / .rbxlx in this folder">
        <div className="row">
          <select
            value={project.roblox.placeFile ?? ''}
            onChange={(e) => updateRoblox(projectId, { placeFile: e.target.value || null })}
            disabled={usingCloud}
          >
            <option value="">None</option>
            {places.map((file) => (
              <option key={file} value={file}>
                {file}
              </option>
            ))}
          </select>
          <button
            className="btn"
            onClick={() => void window.api.roblox.placeFiles(project.path).then(setPlaces)}
          >
            Rescan
          </button>
        </div>
      </Field>

      <Field label="Place ID" hint="the number in the Roblox website URL">
        <div className="row">
          <input
            className="mono"
            inputMode="numeric"
            placeholder="e.g. 1818"
            value={project.roblox.placeId ?? ''}
            onChange={(e) => updateRoblox(projectId, { placeId: e.target.value.trim() || null })}
          />
          <button
            className="btn"
            disabled={busy || !project.roblox.placeId?.trim()}
            onClick={() => void lookup()}
          >
            {busy ? 'Looking up…' : 'Find universe'}
          </button>
        </div>
      </Field>

      <Field label="Universe ID" hint="required by Studio; looked up automatically">
        <input
          className="mono"
          inputMode="numeric"
          placeholder="resolved on launch when the place is public"
          value={project.roblox.universeId ?? ''}
          onChange={(e) => updateRoblox(projectId, { universeId: e.target.value.trim() || null })}
        />
      </Field>

      {note && <p className="muted">{note}</p>}

      <div className="row">
        <button className="btn btn--primary" disabled={busy} onClick={() => void open()}>
          🎮 Open in Roblox Studio
        </button>
      </div>

      <p className="muted">
        {studio ? `Studio: ${studio}` : 'Roblox Studio was not found in the usual install folders.'}
      </p>

      <hr className="rule" />
      <h3 className="section">Asset uploads</h3>
      <AssetUploader projectId={projectId} />
    </>
  )
}

/** Uploads files from this project to Roblox and reports the asset ids back. */
function AssetUploader({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const keySet = useStore((s) => s.robloxKeySet)
  const updateRoblox = useStore((s) => s.updateRoblox)
  const setModal = useStore((s) => s.setModal)
  const [results, setResults] = useState<RobloxUploadResult[]>([])
  const [busy, setBusy] = useState(false)

  if (!project) return null
  const creatorId = project.roblox.creatorId?.trim() ?? ''

  async function upload(files: string[]): Promise<void> {
    if (!project || files.length === 0) return
    setBusy(true)
    setResults([])
    // Sequential: Roblox rate limits asset creation, and per-file feedback is
    // more useful than one combined failure.
    for (const filePath of files) {
      const result = await window.api.roblox.upload({
        filePath,
        creator: { type: project.roblox.creatorType, id: creatorId }
      })
      setResults((prev) => [...prev, result])
    }
    setBusy(false)
  }

  return (
    <>
      {!keySet && (
        <p className="muted">
          No Roblox API key yet.{' '}
          <button className="link-btn" onClick={() => setModal({ kind: 'settings' })}>
            Add one in Settings
          </button>{' '}
          first.
        </p>
      )}

      <Field label="Assets are owned by" hint="uploads are created under this account">
        <div className="row">
          <select
            value={project.roblox.creatorType}
            onChange={(e) =>
              updateRoblox(projectId, { creatorType: e.target.value as 'user' | 'group' })
            }
          >
            <option value="user">My user</option>
            <option value="group">A group</option>
          </select>
          <input
            className="mono"
            inputMode="numeric"
            placeholder={project.roblox.creatorType === 'group' ? 'group id' : 'your user id'}
            value={creatorId}
            onChange={(e) => updateRoblox(projectId, { creatorId: e.target.value.trim() || null })}
          />
        </div>
      </Field>

      <div className="row">
        <button
          className="btn btn--primary"
          disabled={busy || !keySet || !creatorId}
          onClick={async () => {
            const files = await window.api.roblox.pickAssets()
            void upload(files)
          }}
        >
          {busy ? 'Uploading…' : '⬆ Upload assets…'}
        </button>
        {results.length > 0 && (
          <button className="btn" onClick={() => setResults([])}>
            Clear
          </button>
        )}
      </div>

      {results.length > 0 && (
        <div className="upload-results">
          {results.map((result, i) => (
            <div key={i} className={`upload-row${result.ok ? '' : ' upload-row--bad'}`}>
              <span className="upload-file">{result.file}</span>
              {result.ok ? (
                <>
                  <span className="upload-id mono">rbxassetid://{result.assetId}</span>
                  <button
                    className="btn btn--tiny"
                    onClick={() =>
                      void window.api.sys.writeClipboard(`rbxassetid://${result.assetId}`)
                    }
                  >
                    Copy
                  </button>
                </>
              ) : (
                <span className="upload-error">{result.error}</span>
              )}
            </div>
          ))}
        </div>
      )}

      <p className="muted">
        Images upload as Decals, audio as Audio, meshes as Models. Roblox moderates every upload, so
        an id can take a few seconds — and audio in particular is often held for review.
      </p>
    </>
  )
}

function NotionSettings({ projectId }: { projectId: string }): JSX.Element | null {
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const tokenSet = useStore((s) => s.notionTokenSet)
  const updateNotion = useStore((s) => s.updateNotion)
  const setModal = useStore((s) => s.setModal)
  const [draft, setDraft] = useState(project?.notion.target ?? '')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setDraft(project?.notion.target ?? '')
  }, [project?.notion.target])

  if (!project) return null

  async function link(): Promise<void> {
    const target = draft.trim()
    if (!target) {
      updateNotion(projectId, { target: null, kind: null })
      setNote('Unlinked.')
      return
    }
    setBusy(true)
    const result = await window.api.notion.resolve(target)
    setBusy(false)
    if (!result.ok) {
      setNote(result.error)
      return
    }
    updateNotion(projectId, { target, kind: result.kind })
    setNote(`Linked to a Notion ${result.kind}.`)
  }

  return (
    <>
      {!tokenSet && (
        <p className="muted">
          No Notion token yet.{' '}
          <button className="link-btn" onClick={() => setModal({ kind: 'settings' })}>
            Add one in Settings
          </button>{' '}
          first.
        </p>
      )}

      <Field label="Notion database or page" hint="paste the share link">
        <div className="row">
          <input
            className="mono"
            placeholder="https://www.notion.so/…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button className="btn btn--primary" disabled={busy || !tokenSet} onClick={() => void link()}>
            {busy ? 'Checking…' : 'Link'}
          </button>
        </div>
      </Field>

      <p className="muted">
        Remember to share the page with your integration inside Notion (••• → Connections), or the
        API cannot see it.
      </p>

      {note && <p className="muted">{note}</p>}

      {project.notion.target && (
        <div className="row">
          <button className="btn" onClick={() => openNotionPanel(projectId)}>
            Open task board
          </button>
          <button
            className="btn"
            onClick={() => {
              updateNotion(projectId, { target: null, kind: null })
              setDraft('')
              setNote('Unlinked.')
            }}
          >
            Unlink
          </button>
        </div>
      )}
    </>
  )
}

export function TerminalDialog({ terminalId }: { terminalId: string }): JSX.Element | null {
  const term = useStore((s) => s.terminals.find((t) => t.id === terminalId))
  const shells = useStore((s) => s.shells)
  const presets = useStore((s) => s.presets)
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateTerminal)
  const close = useStore((s) => s.setModal)

  if (!term) return null

  return (
    <Modal
      title="Terminal"
      onClose={() => close(null)}
      footer={
        <button className="btn btn--primary" onClick={() => void restartTerminal(term.id)}>
          Restart with these settings
        </button>
      }
    >
      <Field label="Title">
        <div className="row">
          <input value={term.title} onChange={(e) => update(term.id, { title: e.target.value })} />
          <label className="checkbox">
            <input
              type="checkbox"
              checked={term.autoTitle}
              onChange={(e) => update(term.id, { autoTitle: e.target.checked })}
            />
            follow shell
          </label>
        </div>
      </Field>

      <Field label="Command" hint="runs on start; the shell stays open afterwards">
        <input
          className="mono"
          placeholder="e.g. claude --resume"
          value={term.command ?? ''}
          onChange={(e) => update(term.id, { command: e.target.value || null })}
        />
      </Field>

      <Field label="Quick fill">
        <div className="chips">
          {presets.map((p) => (
            <button
              key={p.id}
              className="chip"
              onClick={() =>
                update(term.id, { command: p.command, presetId: p.id, emoji: p.emoji })
              }
            >
              {p.emoji} {p.label}
            </button>
          ))}
        </div>
      </Field>

      <Field label="Working directory">
        <input className="mono" value={term.cwd} onChange={(e) => update(term.id, { cwd: e.target.value })} />
      </Field>

      <Field label="Shell">
        <select
          value={term.shellId ?? ''}
          onChange={(e) => update(term.id, { shellId: e.target.value || null })}
        >
          <option value="">Default ({shells[0]?.label ?? 'system'})</option>
          {shells.map((s) => (
            <option key={s.id} value={s.id}>
              {s.icon} {s.label}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Colour theme" hint="just this terminal">
        <TerminalThemeChoice
          value={term.themeId}
          onPick={(themeId) => update(term.id, { themeId })}
        />
      </Field>

      <Field label="Accent colour">
        <ColorPicker value={term.color} onChange={(color) => update(term.id, { color })} />
      </Field>

      <Field label="Emoji">
        <EmojiPicker value={term.emoji} onChange={(emoji) => update(term.id, { emoji })} />
      </Field>

      <Field label="Font size" hint={term.fontSize ? `${term.fontSize}px` : `inherit (${settings.fontSize}px)`}>
        <div className="row">
          <input
            type="range"
            min={8}
            max={28}
            step={1}
            value={term.fontSize ?? settings.fontSize}
            onChange={(e) => update(term.id, { fontSize: Number(e.target.value) })}
          />
          <button className="btn" onClick={() => update(term.id, { fontSize: null })}>
            Reset
          </button>
        </div>
      </Field>

      <Field label="Background image">
        <BackgroundPicker
          image={term.backgroundImage}
          opacity={term.backgroundOpacity}
          blur={term.backgroundBlur}
          onChange={(patch) => update(term.id, patch)}
        />
      </Field>
    </Modal>
  )
}

type SettingsPage = 'terminal' | 'themes' | 'editor' | 'sessions' | 'roblox' | 'arma' | 'integrations' | 'agent' | 'radar' | 'team' | 'voice'

const SETTINGS_PAGES: { id: SettingsPage; label: string; icon: string }[] = [
  { id: 'terminal', label: 'Terminal', icon: '⌨' },
  { id: 'themes', label: 'Themes', icon: '🎨' },
  { id: 'editor', label: 'Editor', icon: '📝' },
  { id: 'sessions', label: 'Sessions', icon: '🔔' },
  { id: 'roblox', label: 'Roblox', icon: '🎮' },
  { id: 'arma', label: 'Arma Reforger', icon: '🪖' },
  { id: 'integrations', label: 'Integrations', icon: '🔗' },
  { id: 'agent', label: 'Agent tools', icon: '🤖' },
  { id: 'radar', label: 'Radar', icon: '📡' },
  { id: 'team', label: 'Team', icon: '👥' },
  { id: 'voice', label: 'Dictation', icon: '🎙' }
]

/** The page the dialog reopens on, so a second visit lands where the first left off. */
let lastSettingsPage: SettingsPage = 'terminal'

export function SettingsDialog({ initialPage }: { initialPage?: SettingsPage }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const shells = useStore((s) => s.shells)
  const update = useStore((s) => s.updateSettings)
  const close = useStore((s) => s.setModal)
  const [page, setPageState] = useState<SettingsPage>(initialPage ?? lastSettingsPage)
  const setPage = (next: SettingsPage): void => {
    lastSettingsPage = next
    setPageState(next)
  }

  return (
    <Modal title="Settings" onClose={() => close(null)} wide>
      <div className="settings">
        <nav className="settings-nav">
          {SETTINGS_PAGES.map((p) => (
            <button
              key={p.id}
              className={`settings-nav-item${page === p.id ? ' settings-nav-item--active' : ''}`}
              onClick={() => setPage(p.id)}
            >
              <span className="settings-nav-icon">{p.icon}</span>
              {p.label}
            </button>
          ))}
        </nav>
        <div className="settings-page">
          {page === 'themes' && <ThemeSettings />}
          {page === 'terminal' && (
            <>
            <Field label="Font family">
              <input
                className="mono"
                value={settings.fontFamily}
                onChange={(e) => update({ fontFamily: e.target.value })}
              />
            </Field>

            <Field label="Font size" hint={`${settings.fontSize}px`}>
              <input
                type="range"
                min={8}
                max={28}
                value={settings.fontSize}
                onChange={(e) => update({ fontSize: Number(e.target.value) })}
              />
            </Field>

            <Field label="Line height" hint={settings.lineHeight.toFixed(2)}>
              <input
                type="range"
                min={1}
                max={2}
                step={0.05}
                value={settings.lineHeight}
                onChange={(e) => update({ lineHeight: Number(e.target.value) })}
              />
            </Field>

            <Field label="Cursor">
              <div className="row">
                <select
                  value={settings.cursorStyle}
                  onChange={(e) => update({ cursorStyle: e.target.value as typeof settings.cursorStyle })}
                >
                  <option value="bar">Bar</option>
                  <option value="block">Block</option>
                  <option value="underline">Underline</option>
                </select>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.cursorBlink}
                    onChange={(e) => update({ cursorBlink: e.target.checked })}
                  />
                  blink
                </label>
              </div>
            </Field>

            <Field label="Scrollback" hint={`${settings.scrollback} lines`}>
              <input
                type="range"
                min={1000}
                max={100000}
                step={1000}
                value={settings.scrollback}
                onChange={(e) => update({ scrollback: Number(e.target.value) })}
              />
            </Field>

            <Field label="Default shell">
              <select
                value={settings.defaultShellId ?? ''}
                onChange={(e) => update({ defaultShellId: e.target.value || null })}
              >
                <option value="">Auto ({shells[0]?.label ?? 'system'})</option>
                {shells.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.icon} {s.label}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Editor command" hint="used by “Open in editor”">
              <input
                className="mono"
                value={settings.editorCommand}
                onChange={(e) => update({ editorCommand: e.target.value })}
              />
            </Field>

            <Field label="Mouse">
              <div className="col">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.copyOnSelect}
                    onChange={(e) => update({ copyOnSelect: e.target.checked })}
                  />
                  copy on select
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.rightClickPaste}
                    onChange={(e) => update({ rightClickPaste: e.target.checked })}
                  />
                  right click pastes (or copies a selection)
                </label>
              </div>
            </Field>

            <Field label="Behaviour">
              <div className="col">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.confirmOnCloseRunning}
                    onChange={(e) => update({ confirmOnCloseRunning: e.target.checked })}
                  />
                  confirm before closing a running terminal
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={settings.autoStartTerminals}
                    onChange={(e) => update({ autoStartTerminals: e.target.checked })}
                  />
                  relaunch saved terminals when the app starts
                </label>
              </div>
            </Field>

            <h3 className="section">Background</h3>
            <Field label="Default background" hint="used by terminals with no image of their own">
              <BackgroundPicker
                image={settings.defaultBackgroundImage}
                opacity={settings.defaultBackgroundOpacity}
                blur={settings.defaultBackgroundBlur}
                onChange={(patch) =>
                  update({
                    defaultBackgroundImage:
                      patch.backgroundImage !== undefined
                        ? patch.backgroundImage
                        : settings.defaultBackgroundImage,
                    defaultBackgroundOpacity: patch.backgroundOpacity ?? settings.defaultBackgroundOpacity,
                    defaultBackgroundBlur: patch.backgroundBlur ?? settings.defaultBackgroundBlur
                  })
                }
              />
            </Field>
            </>
          )}
          {page === 'editor' && (
            <>
            <Field label="Editor font size" hint={`${settings.editorFontSize}px`}>
              <input
                type="range"
                min={9}
                max={24}
                value={settings.editorFontSize}
                onChange={(e) => update({ editorFontSize: Number(e.target.value) }, false)}
                onMouseUp={() => update({}, true)}
              />
            </Field>

            <Field label="Tab size" hint={`${settings.editorTabSize} spaces`}>
              <input
                type="range"
                min={2}
                max={8}
                step={1}
                value={settings.editorTabSize}
                onChange={(e) => update({ editorTabSize: Number(e.target.value) }, false)}
                onMouseUp={() => update({}, true)}
              />
            </Field>

            <div className="col">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={settings.editorWordWrap}
                  onChange={(e) => update({ editorWordWrap: e.target.checked })}
                />
                word wrap
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={settings.editorMinimap}
                  onChange={(e) => update({ editorMinimap: e.target.checked })}
                />
                show minimap
              </label>
            </div>
            </>
          )}
          {page === 'sessions' && (
            <>
            <h3 className="section">Attention</h3>

            <Field
              label="Flag a terminal after"
              hint={
                settings.attentionIdleMs === 0 ? 'off' : `${(settings.attentionIdleMs / 1000).toFixed(1)}s`
              }
            >
              <input
                type="range"
                min={0}
                max={30000}
                step={1000}
                value={settings.attentionIdleMs}
                onChange={(e) => update({ attentionIdleMs: Number(e.target.value) }, false)}
                onMouseUp={() => update({}, true)}
              />
            </Field>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.attentionNotify}
                disabled={settings.attentionIdleMs === 0}
                onChange={(e) => update({ attentionNotify: e.target.checked }, true)}
              />
              also show a Windows notification
            </label>
            <p className="muted">
              A running terminal that goes quiet for this long — with nothing left in its process tree —
              is marked in the sidebar as wanting you, as is one that rings the bell or exits. Claude
              rings when it stops to ask a question. The mark clears when you open that terminal. Slide to
              0 to switch it off; raise it if sessions that are only thinking get flagged.
            </p>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.runInBackground}
                onChange={(e) => update({ runInBackground: e.target.checked }, true)}
              />
              keep running when the window is closed
            </label>
            <p className="muted">
              Terminals are child processes of Deeproject, so quitting ends every one of them. With this
              on, the close button puts the app in the notification area instead: sessions carry on and
              can still tell you when they finish. Quit for real from the tray icon&rsquo;s menu. Turn it
              off and the close button ends everything, as it used to.
            </p>

            <h3 className="section">Resource monitor</h3>

            <Field
              label="Sample interval"
              hint={settings.statsIntervalMs === 0 ? 'off' : `${(settings.statsIntervalMs / 1000).toFixed(1)}s`}
            >
              <input
                type="range"
                min={0}
                max={10000}
                step={500}
                value={settings.statsIntervalMs}
                onChange={(e) => update({ statsIntervalMs: Number(e.target.value) }, false)}
                onMouseUp={() => update({}, true)}
              />
            </Field>
            <p className="muted">
              Slide to 0 to stop sampling entirely. Each sample walks the process tree of every running
              terminal.
            </p>
            </>
          )}
          {page === 'roblox' && (
            <>
            <h3 className="section">Rojo</h3>

            <Field label="Rojo executable" hint="used when a project doesn't override it">
              <input
                className="mono"
                value={settings.rojoBinary}
                onChange={(e) => update({ rojoBinary: e.target.value })}
              />
            </Field>

            <Field label="Base port" hint="new projects get the next free port from here">
              <input
                type="number"
                min={1024}
                max={65535}
                value={settings.rojoBasePort}
                onChange={(e) => update({ rojoBasePort: Number(e.target.value) || 34872 })}
              />
            </Field>

            <h3 className="section">Open Cloud</h3>

            <RobloxKeyField />
            </>
          )}
          {page === 'arma' && <ArmaSettings />}
          {page === 'team' && <TeamSettings />}
          {page === 'voice' && <VoiceSettings />}
          {page === 'integrations' && (
            <>
            <h3 className="section">Notion</h3>

            <NotionTokenField />

            <h3 className="section">Discord</h3>

            <DiscordTokenField />

            <h3 className="section">Replicate</h3>

            <ReplicateSettings />
            </>
          )}
          {page === 'agent' && (
            <>
            <StudioPolicySettings />
            <hr className="rule" />
            <AgentToolSettings />
            </>
          )}
          {page === 'radar' && (
            <>
            <RadarSettings />
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}

function NotionTokenField(): JSX.Element {
  const tokenSet = useStore((s) => s.notionTokenSet)
  const setTokenSet = useStore((s) => s.setNotionTokenSet)
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(): Promise<void> {
    const token = draft.trim()
    if (!token) return
    setBusy(true)
    await window.api.notion.setToken(token)
    const result = await window.api.notion.verify()
    setBusy(false)
    setTokenSet(result.ok)
    setDraft('')
    setNote(result.ok ? `Connected as ${result.user}.` : (result.error ?? 'Could not verify.'))
  }

  return (
    <>
      <Field
        label="Internal integration token"
        hint={tokenSet ? 'a token is saved' : 'not set'}
      >
        <div className="row">
          <input
            type="password"
            className="mono"
            placeholder={tokenSet ? '•••••••••• (replace)' : 'ntn_… or secret_…'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoComplete="off"
          />
          <button className="btn btn--primary" disabled={busy || !draft.trim()} onClick={() => void save()}>
            {busy ? 'Checking…' : 'Save'}
          </button>
        </div>
      </Field>

      <div className="row">
        <button
          className="btn"
          disabled={busy || !tokenSet}
          onClick={async () => {
            setBusy(true)
            const result = await window.api.notion.verify()
            setBusy(false)
            setNote(result.ok ? `Connected as ${result.user}.` : (result.error ?? 'Failed.'))
          }}
        >
          Test connection
        </button>
        <button
          className="btn"
          disabled={!tokenSet}
          onClick={async () => {
            await window.api.notion.setToken(null)
            setTokenSet(false)
            setNote('Token removed.')
          }}
        >
          Remove token
        </button>
      </div>

      {note && <p className="muted">{note}</p>}
      <p className="muted">
        Create one at notion.so/my-integrations, then share each page or database with it from the
        ••• → Connections menu. The token is encrypted with your Windows account key.
      </p>
    </>
  )
}

function DiscordTokenField(): JSX.Element {
  const tokenSet = useStore((s) => s.discordTokenSet)
  const setTokenSet = useStore((s) => s.setDiscordTokenSet)
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(): Promise<void> {
    const token = draft.trim()
    if (!token) return
    setBusy(true)
    await window.api.discord.setToken(token)
    const result = await window.api.discord.verify()
    setBusy(false)
    setTokenSet(result.ok)
    setDraft('')
    setNote(result.ok ? `Connected as ${result.user}.` : (result.error ?? 'Could not verify.'))
  }

  return (
    <>
      <Field label="Bot token" hint={tokenSet ? 'a token is saved' : 'not set'}>
        <div className="row">
          <input
            type="password"
            className="mono"
            placeholder={tokenSet ? '•••••••••• (replace)' : 'bot token'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoComplete="off"
          />
          <button
            className="btn btn--primary"
            disabled={busy || !draft.trim()}
            onClick={() => void save()}
          >
            {busy ? 'Checking…' : 'Save'}
          </button>
        </div>
      </Field>

      <div className="row">
        <button
          className="btn"
          disabled={busy || !tokenSet}
          onClick={async () => {
            setBusy(true)
            const result = await window.api.discord.verify()
            setBusy(false)
            setNote(result.ok ? `Connected as ${result.user}.` : (result.error ?? 'Failed.'))
          }}
        >
          Test connection
        </button>
        <button
          className="btn"
          disabled={!tokenSet}
          onClick={async () => {
            await window.api.discord.setToken(null)
            setTokenSet(false)
            setNote('Token removed.')
          }}
        >
          Remove token
        </button>
      </div>

      {note && <p className="muted">{note}</p>}

      <ol className="setup-steps">
        <li>
          Create an app at <b>discord.com/developers/applications</b> → New Application, then open
          the <b>Bot</b> tab and Reset Token to copy one.
        </li>
        <li>
          On that same Bot tab, switch on <b>Message Content Intent</b> under Privileged Gateway
          Intents. Without it Discord strips the text out of every post.
        </li>
        <li>
          Invite it with the link below, choosing the server with your bug forum.{' '}
          <button
            className="link-btn"
            onClick={() => {
              const url =
                'https://discord.com/developers/applications'
              window.open(url, '_blank')
            }}
          >
            Open the developer portal
          </button>
        </li>
        <li>Paste the token above and hit Save, then link a forum in a project’s Reports tab.</li>
      </ol>

      <Field label="Invite link" hint="fill in your application id">
        <input
          className="mono"
          readOnly
          value={INVITE_URL}
          onFocus={(e) => e.currentTarget.select()}
        />
      </Field>

      <p className="muted">
        Those permissions are View Channel, Read Message History and Manage Threads — read the
        forum, and retag or close posts. Discord has no read-only API for guild content and a
        personal account token breaks their terms, so a bot is the supported route. The token is
        encrypted with your Windows account key.
      </p>
    </>
  )
}

/**
 * View Channel (1<<10) + Read Message History (1<<16) + Manage Threads (1<<34).
 */
const INVITE_URL =
  'https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&scope=bot&permissions=17179935744'

/**
 * The Replicate token and which model to draw with. Kept beside the Roblox key
 * because the two are usually used together: generate a texture, upload it,
 * paste the id.
 */
function ReplicateSettings(): JSX.Element {
  const keySet = useStore((s) => s.replicateKeySet)
  const setKeySet = useStore((s) => s.setReplicateKeySet)
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [openAiSet, setOpenAiSet] = useState(false)
  const [openAiDraft, setOpenAiDraft] = useState('')
  // Whether a second key is needed is a property of the model, not of its
  // name: gpt-image-1.5 is hosted, gpt-image-1 beside it is only proxied. So
  // the model is asked, and the field appears only when the answer is yes.
  const [openAi, setOpenAi] = useState(false)

  useEffect(() => {
    void window.api.replicate.hasOpenAiKey().then(setOpenAiSet)
  }, [])

  useEffect(() => {
    let alive = true
    void window.api.replicate.modelNeedsOpenAiKey(settings.imageModel).then((needs) => {
      if (alive) setOpenAi(needs)
    })
    return () => {
      alive = false
    }
  }, [settings.imageModel])

  async function save(): Promise<void> {
    const key = draft.trim()
    if (!key) return
    setBusy(true)
    await window.api.replicate.setKey(key)
    const result = await window.api.replicate.verify()
    setBusy(false)
    setKeySet(result.ok)
    setDraft('')
    setNote(result.ok ? `Signed in as ${result.user}.` : (result.error ?? 'Could not verify.'))
  }

  return (
    <>
      <Field label="API token" hint={keySet ? 'a token is saved' : 'not set'}>
        <div className="row">
          <input
            type="password"
            className="mono"
            placeholder={keySet ? '•••••••••• (replace)' : 'r8_…'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoComplete="off"
          />
          <button
            className="btn btn--primary"
            disabled={busy || !draft.trim()}
            onClick={() => void save()}
          >
            {busy ? 'Checking…' : 'Save'}
          </button>
        </div>
      </Field>

      <Field label="Image model" hint="owner/name on Replicate">
        <input
          className="mono"
          value={settings.imageModel}
          spellCheck={false}
          onChange={(e) => update({ imageModel: e.target.value }, false)}
          onBlur={() => update({}, true)}
        />
      </Field>

      <p className="muted">
        Gives every Claude session in a project a <code>generate_image</code> tool: it writes the
        image into the project folder and hands back the path, so the next call can upload it to
        Roblox and return an <code>rbxassetid://</code>.
      </p>

      {openAi && (
        <Field label="OpenAI API key" hint={openAiSet ? 'a key is saved' : 'not set'}>
          <div className="row">
            <input
              type="password"
              className="mono"
              placeholder={openAiSet ? '•••••••••• (replace)' : 'sk-…'}
              value={openAiDraft}
              onChange={(e) => setOpenAiDraft(e.target.value)}
              autoComplete="off"
            />
            <button
              className="btn btn--primary"
              disabled={!openAiDraft.trim()}
              onClick={async () => {
                await window.api.replicate.setOpenAiKey(openAiDraft.trim())
                setOpenAiSet(true)
                setOpenAiDraft('')
                setNote('OpenAI key saved.')
              }}
            >
              Save
            </button>
          </div>
        </Field>
      )}

      {openAi && !openAiSet && (
        <p className="warn-note">
          <code>{settings.imageModel}</code> runs on Replicate but is billed by OpenAI, so it needs
          an OpenAI key of its own as well. Add one above, or set the model to something Replicate
          runs itself — <code>black-forest-labs/flux-1.1-pro</code> for quality,{' '}
          <code>black-forest-labs/flux-schnell</code> for speed — and the Replicate token alone is
          enough.
        </p>
      )}

      <div className="row">
        <button
          className="btn"
          disabled={busy || !keySet}
          onClick={async () => {
            setBusy(true)
            const result = await window.api.replicate.verify()
            setBusy(false)
            setNote(result.ok ? `Signed in as ${result.user}.` : (result.error ?? 'Failed.'))
          }}
        >
          Test token
        </button>
        <button
          className="btn"
          disabled={!keySet}
          onClick={async () => {
            await window.api.replicate.setKey(null)
            setKeySet(false)
            setNote('Token removed.')
          }}
        >
          Remove
        </button>
      </div>
      {note && <p className="muted">{note}</p>}
    </>
  )
}

/**
 * The trend radar: where it reads, when, and the app it reads through.
 *
 * The Reddit credentials need explaining rather than just asking for, because
 * "create an app" sounds like far more than it is and the reason for it is not
 * obvious — anonymous access simply stopped working.
 */
/**
 * What a Claude session is allowed to reach beyond its own project.
 *
 * Written to be read before it is switched on. Both of these hand real power
 * to something that acts on its own, and the difference between them matters:
 * a browser in a panel is bounded and watchable, the desktop is neither. The
 * copy says what each one can actually do rather than what it is called.
 */
/** The studio policy: saved to its own file, since it is the studio's text and not a preference. */
function StudioPolicySettings(): JSX.Element {
  const [saved, setSaved] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.api.policy.get().then(
      (text) => {
        setSaved(text)
        setDraft(text)
      },
      (err) => setError(String(err))
    )
  }, [])

  async function save(): Promise<void> {
    try {
      await window.api.policy.set(draft)
      setSaved(draft)
      setError(null)
    } catch (err) {
      setError(String(err))
    }
  }

  return (
    <>
      <h3 className="section">Studio policy</h3>
      <p className="muted">
        Every Claude session started from Deeproject works under this: new, resumed, after a
        compaction, its subagents, the triage watcher and the radar. A session that is already open
        picks up a change the next time it is resumed. Leave it empty for none.
      </p>
      <textarea
        className="triage-prompt"
        aria-label="Studio policy"
        rows={14}
        spellCheck={false}
        disabled={saved === null}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="row">
        <button
          className="btn btn--primary"
          disabled={saved === null || draft === saved}
          onClick={() => void save()}
        >
          Save policy
        </button>
      </div>
      {error && <p className="warn-note">{error}</p>}
    </>
  )
}

function AgentToolSettings(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const [armed, setArmed] = useState(false)
  const [unavailable, setUnavailable] = useState<string | null>(null)

  useEffect(() => {
    void window.api.desktop.armed().then(setArmed)
    void window.api.desktop.available().then(setUnavailable)
    return window.api.desktop.onArmed(setArmed)
  }, [])

  return (
    <>
      <p className="muted">
        Extra tools for the Claude sessions you start in a terminal. Neither is ever given to the
        triage watcher or the radar: those run on a timer with permissions skipped, and a
        background process that can click things is not a trade worth making. The grant travels in
        the tool server&rsquo;s address, so a session cannot widen it by editing its own config.
      </p>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={settings.browserToolsEnabled}
          onChange={(e) => update({ browserToolsEnabled: e.target.checked })}
        />
        let sessions drive a browser
      </label>
      <p className="muted">
        Gives new sessions Playwright MCP: navigating, clicking, filling forms, uploading files,
        handling tabs and dialogs, and reading pages through their accessibility tree. It opens its
        own Chrome (or Edge) window you can watch, on a throwaway in-memory profile &mdash; signed
        out of everything, with none of your own logins reachable. The first session fetches it
        through <code>npx</code>, which takes a moment.
      </p>

      <hr className="rule" />

      <label className="checkbox">
        <input
          type="checkbox"
          checked={settings.desktopToolsEnabled}
          onChange={(e) => update({ desktopToolsEnabled: e.target.checked })}
        />
        let sessions control the mouse, keyboard and screen
      </label>
      <p className="muted">
        Adds <code>desktop_screenshot</code>, <code>desktop_click</code>,{' '}
        <code>desktop_type</code>, <code>desktop_key</code> and window focusing. This is the whole
        machine, not a sandbox: anything you can click, it can click, and a click has no undo.
        Worth it for driving Studio or an app with no API; worth thinking about first.
      </p>

      {unavailable && <p className="warn-note">Input is unavailable here: {unavailable}</p>}

      {settings.desktopToolsEnabled && (
        <>
          {armed && (
            <div className="armed-banner">
              <b>Desktop control is live.</b> A session can move your pointer and type right now.
            </div>
          )}
          <div className="row">
            <button
              className={armed ? 'btn' : 'btn btn--primary'}
              onClick={async () => setArmed(await window.api.desktop.arm(!armed))}
            >
              {armed ? 'Switch desktop control off' : 'Arm desktop control'}
            </button>
          </div>
          <p className="muted">
            A second switch, because the first one only decides whether the tools are{' '}
            <em>offered</em>. Until this is armed every one of them is refused, and it is never
            saved &mdash; closing Deeproject disarms it, so a machine left running overnight is not
            still armed in the morning.
          </p>
        </>
      )}
    </>
  )
}

function ArmaSettings(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const [status, setStatus] = useState<ArmaStatus | null>(null)

  // Re-detected whenever a folder changes, so the list below is what a session
  // would actually be able to read.
  useEffect(() => {
    let live = true
    void window.api.arma.status().then((s) => live && setStatus(s))
    return () => {
      live = false
    }
  }, [settings.armaGamePath, settings.armaModsPath])

  const pick = async (key: 'armaGamePath' | 'armaModsPath'): Promise<void> => {
    const [chosen] = await window.api.dialog.pickFolder()
    if (chosen) update({ [key]: chosen.path })
  }

  const vanilla = status?.sources.find((s) => s.kind === 'vanilla')
  const mods = status?.sources.filter((s) => s.kind === 'mod') ?? []

  return (
    <>
      <p className="muted">
        Every Claude session can read the base game and your installed mods straight from their{' '}
        <code>.pak</code> archives: find where a class is declared and which mods override it,
        search scripts, prefabs and configs, read any file, and copy assets into a project. Nothing
        to install &mdash; the tools appear in a session whenever something below is found.
      </p>

      <Field label="Game folder" hint={settings.armaGamePath ? 'set by you' : 'found through Steam'}>
        <div className="row">
          <input
            className="mono"
            placeholder={status?.gameDir ?? 'not found'}
            value={settings.armaGamePath}
            onChange={(e) => update({ armaGamePath: e.target.value })}
          />
          <button className="btn" onClick={() => void pick('armaGamePath')}>
            Browse…
          </button>
        </div>
      </Field>

      <Field
        label="Mods folder"
        hint={settings.armaModsPath ? 'set by you' : 'Documents\\My Games\\ArmaReforger\\addons'}
      >
        <div className="row">
          <input
            className="mono"
            placeholder={status?.modsDirs[0] ?? 'not found'}
            value={settings.armaModsPath}
            onChange={(e) => update({ armaModsPath: e.target.value })}
          />
          <button className="btn" onClick={() => void pick('armaModsPath')}>
            Browse…
          </button>
        </div>
      </Field>

      <h3 className="section">What sessions can read</h3>
      {!status ? (
        <p className="muted">Looking…</p>
      ) : status.sources.length === 0 ? (
        <p className="warn-note">
          Nothing found. Point the fields above at the game&rsquo;s install folder and at the folder
          holding your mods.
        </p>
      ) : (
        <div className="arma-sources">
          <div className="arma-source arma-source--vanilla">
            <span className="arma-source-name">Base game</span>
            <span className="arma-source-meta">
              {vanilla ? `${vanilla.paks} archives · ${(vanilla.megabytes / 1024).toFixed(1)} GB` : 'not found'}
            </span>
          </div>
          {mods.map((m) => (
            <div key={m.id} className="arma-source">
              <span className="arma-source-name" title={m.id}>
                {m.id.replace(/_[0-9A-F]{16}$/, '')}
              </span>
              <span className="arma-source-meta">
                {m.paks} {m.paks === 1 ? 'archive' : 'archives'} ·{' '}
                {m.megabytes < 1 ? 'under 1 MB' : `${m.megabytes.toLocaleString()} MB`}
              </span>
            </div>
          ))}
        </div>
      )}
      {status && status.sources.length > 0 && (
        <p className="muted">
          Tools: <code>arma_sources</code>, <code>arma_find_class</code>, <code>arma_search</code>,{' '}
          <code>arma_read_file</code>, <code>arma_list_files</code>, <code>arma_extract</code>. New
          terminals get them; ones already open need restarting.
        </p>
      )}
    </>
  )
}

function RadarSettings(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const [hasCreds, setHasCreds] = useState(false)
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [subs, setSubs] = useState(settings.radarSubreddits.join('\n'))
  const [brief, setBrief] = useState(settings.radarBrief)

  useEffect(() => {
    void window.api.radar.hasCredentials().then(setHasCreds)
  }, [])

  async function save(): Promise<void> {
    setBusy(true)
    await window.api.radar.setCredentials({ clientId: id.trim(), clientSecret: secret.trim() })
    const result = await window.api.radar.verify()
    setBusy(false)
    setHasCreds(result.ok)
    if (result.ok) {
      setId('')
      setSecret('')
    }
    setNote(result.ok ? 'Reddit accepted the app.' : (result.error ?? 'Could not verify.'))
  }

  return (
    <>
      <p className="muted">
        Reads the game-development subreddits once a day and hands what is moving to a
        non-interactive Claude, which decides what is actually worth knowing — the two are not the
        same thing, and sorting by upvotes gets you screenshots. Open it with{' '}
        <b>📡 Radar</b> in the sidebar footer.
      </p>

      {!hasCreds && (
        <p className="warn-note">
          Reddit no longer serves its JSON to anonymous clients, so this needs an app of your own.
          At <code>reddit.com/prefs/apps</code> press <b>create another app…</b>, choose{' '}
          <b>script</b>, put <code>http://localhost</code> as the redirect, and copy the id and
          secret in below. Two minutes, no cost.
        </p>
      )}

      <Field label="App id" hint={hasCreds ? 'saved' : 'not set'}>
        <input
          className="mono"
          placeholder={hasCreds ? '•••••••••• (replace)' : 'under the app name'}
          value={id}
          onChange={(e) => setId(e.target.value)}
          autoComplete="off"
        />
      </Field>
      <Field label="App secret">
        <div className="row">
          <input
            type="password"
            className="mono"
            placeholder={hasCreds ? '•••••••••• (replace)' : 'the secret beside it'}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            autoComplete="off"
          />
          <button
            className="btn btn--primary"
            disabled={busy || !id.trim() || !secret.trim()}
            onClick={() => void save()}
          >
            {busy ? 'Checking…' : 'Save'}
          </button>
        </div>
      </Field>
      {note && <p className="muted">{note}</p>}

      <Field
        label="Read daily at"
        hint={settings.radarHour < 0 ? 'never' : `${String(settings.radarHour).padStart(2, '0')}:00`}
      >
        <input
          type="range"
          min={-1}
          max={23}
          value={settings.radarHour}
          onChange={(e) => update({ radarHour: Number(e.target.value) }, false)}
          onMouseUp={() => update({}, true)}
        />
      </Field>

      <Field label="Look back" hint={`${settings.radarLookbackHours} hours`}>
        <input
          type="range"
          min={12}
          max={72}
          step={6}
          value={settings.radarLookbackHours}
          onChange={(e) => update({ radarLookbackHours: Number(e.target.value) }, false)}
          onMouseUp={() => update({}, true)}
        />
      </Field>

      <Field label="Posts read per run" hint={String(settings.radarCandidates)}>
        <input
          type="range"
          min={40}
          max={200}
          step={10}
          value={settings.radarCandidates}
          onChange={(e) => update({ radarCandidates: Number(e.target.value) }, false)}
          onMouseUp={() => update({}, true)}
        />
      </Field>
      <p className="muted">
        Everything collected is ranked by how fast it is moving for its age; this is how many
        survive that and get read properly. More is a better picture and a longer, dearer run.
      </p>

      <Field label="What to look for" stacked>
        <textarea
          className="triage-prompt"
          rows={12}
          spellCheck={false}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          onBlur={() => update({ radarBrief: brief })}
        />
      </Field>
      <p className="muted">
        The editorial brief, and the whole difference between a useful digest and a summary of
        Reddit. It ships aimed at mechanics, systems and ideas worth borrowing, and deliberately
        ignores funding, marketing and industry talk &mdash; rewrite it if you want something else.
      </p>
      <div className="row">
        <button
          className="btn"
          onClick={() => {
            setBrief(DEFAULT_RADAR_BRIEF)
            update({ radarBrief: DEFAULT_RADAR_BRIEF })
          }}
        >
          Reset the brief
        </button>
      </div>

      <Field label="Subreddits" stacked>
        <textarea
          className="triage-prompt"
          rows={8}
          spellCheck={false}
          value={subs}
          onChange={(e) => setSubs(e.target.value)}
          onBlur={() =>
            update({
              radarSubreddits: subs
                .split(/[\s,]+/)
                .map((s) => s.replace(/^\/?r\//, '').trim())
                .filter(Boolean)
            })
          }
        />
      </Field>
      <p className="muted">One per line. Leading <code>r/</code> is fine.</p>
    </>
  )
}

function RobloxKeyField(): JSX.Element {
  const keySet = useStore((s) => s.robloxKeySet)
  const setKeySet = useStore((s) => s.setRobloxKeySet)
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(): Promise<void> {
    const key = draft.trim()
    if (!key) return
    setBusy(true)
    await window.api.roblox.setApiKey(key)
    const result = await window.api.roblox.verifyApiKey()
    setBusy(false)
    setKeySet(result.ok)
    setDraft('')
    setNote(result.ok ? 'Key accepted.' : (result.error ?? 'Could not verify.'))
  }

  return (
    <>
      <Field label="Open Cloud API key" hint={keySet ? 'a key is saved' : 'not set'}>
        <div className="row">
          <input
            type="password"
            className="mono"
            placeholder={keySet ? '•••••••••• (replace)' : 'Open Cloud API key'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoComplete="off"
          />
          <button
            className="btn btn--primary"
            disabled={busy || !draft.trim()}
            onClick={() => void save()}
          >
            {busy ? 'Checking…' : 'Save'}
          </button>
        </div>
      </Field>

      <div className="row">
        <button
          className="btn"
          disabled={busy || !keySet}
          onClick={async () => {
            setBusy(true)
            const result = await window.api.roblox.verifyApiKey()
            setBusy(false)
            setNote(result.ok ? 'Key accepted.' : (result.error ?? 'Failed.'))
          }}
        >
          Test key
        </button>
        <button
          className="btn"
          disabled={!keySet}
          onClick={async () => {
            await window.api.roblox.setApiKey(null)
            setKeySet(false)
            setNote('Key removed.')
          }}
        >
          Remove key
        </button>
      </div>

      {note && <p className="muted">{note}</p>}

      <ol className="setup-steps">
        <li>
          Open <b>create.roblox.com/dashboard/credentials</b> → Create API Key.
        </li>
        <li>
          Add the <b>Assets</b> API system, pick your user (or group) under it, and tick{' '}
          <b>write</b> — plus <b>read</b> so uploads can be polled.
        </li>
        <li>
          Under Security, add <b>0.0.0.0/0</b> to accepted IPs unless you have a fixed address, set
          an expiry, then save and copy the key.
        </li>
        <li>Paste it above, then set each project’s creator id in its Roblox tab.</li>
      </ol>

      <p className="muted">
        This uploads real, publicly-owned assets to your account and cannot be undone from here —
        uploads are moderated by Roblox and count against your limits. The key is encrypted with
        your Windows account key.
      </p>
    </>
  )
}

export function PresetsDialog(): JSX.Element {
  const presets = useStore((s) => s.presets)
  const update = useStore((s) => s.updatePreset)
  const add = useStore((s) => s.addPreset)
  const remove = useStore((s) => s.removePreset)
  const close = useStore((s) => s.setModal)

  return (
    <Modal
      title="Launch presets"
      wide
      onClose={() => close(null)}
      footer={
        <button className="btn btn--primary" onClick={() => add()}>
          Add preset
        </button>
      }
    >
      <p className="muted">
        Pinned presets appear as one-click buttons on every project row in the sidebar.
      </p>
      <div className="preset-list">
        {presets.map((p) => (
          <div className="preset" key={p.id} style={{ ['--accent' as string]: p.color ?? '#7c8cff' }}>
            <input
              className="preset-emoji"
              value={p.emoji}
              maxLength={4}
              onChange={(e) => update(p.id, { emoji: e.target.value })}
            />
            <input
              className="preset-label"
              value={p.label}
              onChange={(e) => update(p.id, { label: e.target.value })}
            />
            <input
              className="preset-cmd mono"
              placeholder="(plain shell)"
              value={p.command ?? ''}
              onChange={(e) => update(p.id, { command: e.target.value || null })}
            />
            <input
              type="color"
              className="preset-color"
              value={p.color ?? '#7c8cff'}
              onChange={(e) => update(p.id, { color: e.target.value })}
            />
            <label className="checkbox" title="Show on project rows">
              <input
                type="checkbox"
                checked={p.pinned}
                onChange={(e) => update(p.id, { pinned: e.target.checked })}
              />
              pin
            </label>
            <button
              className="icon-btn"
              disabled={p.builtin}
              title={p.builtin ? 'Built-in presets cannot be deleted' : 'Delete preset'}
              onClick={() => remove(p.id)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
