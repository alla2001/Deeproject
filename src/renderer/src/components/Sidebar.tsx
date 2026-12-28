import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project, SidebarGroup, TerminalConfig } from '@shared/types'
import { useStore } from '../state'
import { useMenu, type MenuItem } from './ContextMenu'
import {
  closeTerminal,
  launchPreset,
  openDiscordPanel,
  openFilesPanel,
  openIdeasPanel,
  openInStudio,
  openNotionPanel,
  openRojoPanel,
  openTerminal,
  restartTerminal,
  stopTerminal,
  togglePause,
  toggleRojo,
  openWatchPanel,
  openRadarPanel,
  openHunterPanel,
  openTeamPanel
} from '../lib/actions'
import { openQuestions, useCreative } from '../lib/creative'
import { colleaguesOn, describeActivity, isPresent, useTeam } from '../lib/team'

/** Short enough to sit in a sidebar row without pushing the title out. */
const ATTENTION_BADGE: Record<'bell' | 'quiet' | 'exited', string> = {
  bell: 'asking',
  quiet: 'idle',
  exited: 'done'
}

const ATTENTION_TITLE: Record<'bell' | 'quiet' | 'exited', string> = {
  bell: 'This terminal rang for you.',
  quiet: 'This terminal has gone quiet — finished, or waiting on you.',
  exited: 'This terminal finished.'
}

function StatusDot({ id }: { id: string }): JSX.Element {
  const status = useStore((s) => s.statuses[id] ?? 'stopped')
  return <span className={`dot dot--${status}`} title={status} />
}

/** Clicking the running-port chip stops the server. */
async function stopRojoFromChip(projectId: string): Promise<void> {
  await window.api.rojo.stop(projectId)
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return ''
  const mb = bytes / 1024 / 1024
  if (mb < 1024) return `${mb.toFixed(0)}M`
  return `${(mb / 1024).toFixed(1)}G`
}

function TerminalRow({
  term,
  projectName
}: {
  term: TerminalConfig
  projectName: string
}): JSX.Element {
  const status = useStore((s) => s.statuses[term.id] ?? 'stopped')
  const active = useStore((s) => s.activeTerminalId === term.id)
  const isOpen = useStore((s) => s.openPanels.includes(term.id))
  const stats = useStore((s) => s.stats[term.id])
  const attention = useStore((s) => s.attention[term.id])
  const preset = useStore((s) => s.presets.find((p) => p.id === term.presetId))
  const setModal = useStore((s) => s.setModal)
  const openMenu = useMenu((s) => s.open)
  // For the project actions on this row's menu.
  const project = useStore((s) => s.projects.find((p) => p.id === term.projectId))
  const rojoState = useStore((s) => s.rojoStates[term.projectId])
  const rojoStatus = rojoState?.status ?? 'stopped'
  const rojoRunning = rojoStatus === 'running' || rojoStatus === 'starting'
  const rojoPort = rojoState?.port ?? project?.rojo.port ?? ''

  // Terminals default to the project's name, which reads as a duplicate of the
  // header they sit under. Show what the terminal actually runs instead, unless
  // the title has been customised.
  const label =
    term.title === projectName ? (preset?.label ?? term.command ?? 'shell') : term.title

  const items: MenuItem[] = [
    { label: 'Customise…', onClick: () => setModal({ kind: 'terminal', terminalId: term.id }) },
    { separator: true },
    { label: 'Restart', onClick: () => void restartTerminal(term.id) },
    { label: 'Stop', onClick: () => void stopTerminal(term.id), disabled: status !== 'running' },
    {
      label: term.paused ? 'Resume' : 'Pause (free its resources)',
      onClick: () => void togglePause(term.id)
    },
    // The project's own actions, reachable from the terminal you are working
    // in. Which project a terminal belongs to is the whole reason it is here,
    // so its server and its panels belong on this menu too.
    { separator: true },
    {
      label: rojoRunning ? `Stop Rojo (:${rojoPort})` : `Start Rojo (:${rojoPort})`,
      hint: project?.name,
      onClick: () => void toggleRojo(term.projectId)
    },
    { label: 'Rojo output', onClick: () => openRojoPanel(term.projectId) },
    { label: 'Open in Roblox Studio', onClick: () => void openInStudio(term.projectId) },
    { separator: true },
    { label: 'Browse files', onClick: () => openFilesPanel(term.projectId) },
    { label: 'Tasks (Notion)', onClick: () => openNotionPanel(term.projectId) },
    { label: 'Bug reports (Discord)', onClick: () => openDiscordPanel(term.projectId) },
    {
      label: 'Configure project…',
      onClick: () => setModal({ kind: 'project', projectId: term.projectId })
    },
    { separator: true },
    { label: 'Close terminal', onClick: () => void closeTerminal(term.id), danger: true }
  ]

  const wants = attention?.needsYou === true && !term.paused
  const working = attention?.activity === 'busy' && status === 'running' && !term.paused

  return (
    <div
      className={`term-row${active ? ' term-row--active' : ''}${wants ? ' term-row--wants' : ''}`}
      style={{ ['--accent' as string]: term.color }}
      onClick={() => openTerminal(term.id)}
      onContextMenu={(e) => openMenu(e, items)}
      title={
        wants
          ? `${ATTENTION_TITLE[attention!.reason ?? 'quiet']}\n\n${attention!.tail || 'No output to show.'}`
          : `${term.command ?? 'shell'}\n${term.cwd}`
      }
    >
      <span className="term-row-emoji">{term.emoji}</span>
      <span className="term-row-title">{label}</span>
      {/* A terminal that wants you says so instead of showing its memory use. */}
      {wants ? (
        <span className="term-row-wants">{ATTENTION_BADGE[attention!.reason ?? 'quiet']}</span>
      ) : (
        status === 'running' &&
        !term.paused &&
        stats && (
          <span
            className="term-row-stats"
            title={`${stats.cpu.toFixed(1)}% CPU · ${stats.processes} processes`}
          >
            {stats.cpu >= 1 ? `${stats.cpu.toFixed(0)}%` : ''} {formatBytes(stats.memory)}
          </span>
        )
      )}
      {term.paused && <span className="term-row-badge term-row-badge--paused">paused</span>}
      {!isOpen && !term.paused && <span className="term-row-badge">closed</span>}
      {term.paused ? (
        <span className="dot dot--paused" title="paused" />
      ) : working ? (
        <span className="dot dot--working" title="working" />
      ) : (
        <StatusDot id={term.id} />
      )}
    </div>
  )
}

function ProjectGroup({
  project,
  filter,
  onDragStart,
  onDropOn
}: {
  project: Project
  filter: string
  onDragStart: (id: string) => void
  onDropOn: (id: string, before: boolean) => void
}): JSX.Element {
  // Select the stable array and narrow it here: a selector that builds a new
  // array would re-fire useSyncExternalStore on every render.
  const allTerminals = useStore((s) => s.terminals)
  const terminals = useMemo(
    () => allTerminals.filter((t) => t.projectId === project.id),
    [allTerminals, project.id]
  )
  const presets = useStore((s) => s.presets)
  const updateProject = useStore((s) => s.updateProject)
  const removeProject = useStore((s) => s.removeProject)
  const setModal = useStore((s) => s.setModal)
  const editorCommand = useStore((s) => s.settings.editorCommand)
  const rojoState = useStore((s) => s.rojoStates[project.id])
  const openMenu = useMenu((s) => s.open)
  const [missing, setMissing] = useState(false)
  const [dropEdge, setDropEdge] = useState<'top' | 'bottom' | null>(null)

  useEffect(() => {
    let alive = true
    void window.api.sys.pathExists(project.path).then((ok) => {
      if (alive) setMissing(!ok)
    })
    return () => {
      alive = false
    }
  }, [project.path])

  const rojoStatus = rojoState?.status ?? 'stopped'
  const rojoRunning = rojoStatus === 'running' || rojoStatus === 'starting'
  const rojoPort = rojoState?.port ?? project.rojo.port
  // The ＋ button launches this one; everything else is a click away in ⋯.
  const defaultPreset = presets.find((p) => p.pinned) ?? presets[0]
  const visibleTerminals = filter
    ? terminals.filter((t) => t.title.toLowerCase().includes(filter))
    : terminals
  const collapsed = project.collapsed && !filter

  const setProjectGroup = useStore((s) => s.setProjectGroup)
  const groups = useStore((s) => s.groups)
  const menuItems: MenuItem[] = [
    // Every preset lives here now that the row only has a single ＋ button.
    ...presets.map((preset) => ({
      label: `${preset.emoji}  ${preset.label}`,
      hint: preset.command ?? 'shell',
      onClick: () => launchPreset(project.id, preset)
    })),
    { separator: true },
    {
      label: 'Configure project…',
      hint: 'look, Rojo, Roblox, tasks',
      onClick: () => setModal({ kind: 'project', projectId: project.id })
    },
    { separator: true },
    ...groups
      .filter((g) => g.id !== project.groupId)
      .map((g) => ({
        label: `Move to ${g.name}`,
        hint: 'group',
        onClick: () => setProjectGroup(project.id, g.id)
      })),
    {
      label: 'New group with this project…',
      onClick: () => setModal({ kind: 'group', projectId: project.id })
    },
    ...(project.groupId
      ? [{ label: 'Remove from group', onClick: () => setProjectGroup(project.id, null) }]
      : []),
    { separator: true },
    { label: 'Browse files', onClick: () => openFilesPanel(project.id) },
    { label: 'Tasks (Notion)', onClick: () => openNotionPanel(project.id) },
    { label: 'Bug reports (Discord)', onClick: () => openDiscordPanel(project.id) },
    {
      label: rojoRunning ? `Stop Rojo (:${rojoPort})` : `Start Rojo (:${rojoPort})`,
      onClick: () => void toggleRojo(project.id)
    },
    { label: 'Rojo output', onClick: () => openRojoPanel(project.id) },
    { label: 'Open in Roblox Studio', onClick: () => void openInStudio(project.id) },
    {
      label: project.team.shared ? 'Shared with team…' : 'Share with team…',
      onClick: () => setModal({ kind: 'project', projectId: project.id, tab: 'team' })
    },
    { separator: true },
    { label: 'Open in file explorer', onClick: () => void window.api.sys.reveal(project.path) },
    {
      label: 'Open in external editor',
      onClick: () => void window.api.sys.openInEditor(project.path, editorCommand)
    },
    { separator: true },
    {
      label: 'Remove project',
      danger: true,
      onClick: async () => {
        const ok = await window.api.dialog.confirm({
          title: 'Remove project',
          message: `Remove "${project.name}"?`,
          detail: `Its ${terminals.length} terminal(s) will be closed. The folder on disk is not touched.`,
          confirmLabel: 'Remove'
        })
        if (!ok) return
        for (const t of terminals) await closeTerminal(t.id, true)
        removeProject(project.id)
      }
    }
  ]

  return (
    <div
      className={`project${collapsed ? '' : ' project--open'}${dropEdge ? ` project--drop-${dropEdge}` : ''}`}
      style={{ ['--accent' as string]: project.color }}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        onDragStart(project.id)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        setDropEdge(e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom')
      }}
      onDragLeave={() => setDropEdge(null)}
      onDrop={(e) => {
        e.preventDefault()
        const before = dropEdge === 'top'
        setDropEdge(null)
        onDropOn(project.id, before)
      }}
    >
      <div
        className="project-row"
        onClick={() => updateProject(project.id, { collapsed: !project.collapsed })}
        onContextMenu={(e) => openMenu(e, menuItems)}
        title={project.path}
      >
        <span className={`chevron${collapsed ? '' : ' chevron--open'}`}>▸</span>
        <span className="project-emoji">{project.emoji}</span>
        <span className="project-name">{project.name}</span>
        {missing && (
          <span className="project-warn" title="Folder not found on disk">
            !
          </span>
        )}
        <QuestionsChip projectId={project.id} />
        <TeamChip projectId={project.id} />
        {/* Only while collapsed — expanded projects show state on the Rojo pill. */}
        {collapsed && rojoRunning && (
          <span
            className={`rojo-chip rojo-chip--${rojoStatus}`}
            title={`Rojo serving on port ${rojoPort} — click to stop`}
            onClick={(e) => {
              e.stopPropagation()
              void stopRojoFromChip(project.id)
            }}
          >
            ⬤ {rojoPort}
          </span>
        )}
        {collapsed && rojoStatus === 'error' && (
          <span className="rojo-chip rojo-chip--error" title={rojoState?.message ?? 'Rojo error'}>
            rojo !
          </span>
        )}
        {/* Only worth saying while the terminals themselves are out of sight. */}
        {collapsed && <span className="project-count">{terminals.length || ''}</span>}

        {/* Two controls only: start the usual thing, or open everything else. */}
        <span className="project-actions" onClick={(e) => e.stopPropagation()}>
          <button
            className="row-btn row-btn--primary"
            title={
              defaultPreset
                ? `New terminal — ${defaultPreset.label}\n${defaultPreset.command ?? 'shell'}`
                : 'New terminal'
            }
            disabled={!defaultPreset}
            onClick={() => defaultPreset && launchPreset(project.id, defaultPreset)}
          >
            ＋
          </button>
          <button
            className="row-btn"
            title="Configure project"
            onClick={() => setModal({ kind: 'project', projectId: project.id })}
          >
            ⚙
          </button>
          <button
            className="row-btn"
            title="More actions"
            onClick={(e) => openMenu(e, menuItems)}
          >
            ⋯
          </button>
        </span>
      </div>

      {!collapsed && (
        /*
          Words alone. Six emoji at this size read as texture rather than icons,
          and they were the loudest thing under the project name while being the
          least important — these are shortcuts to panels, not the content. Only
          Rojo keeps a mark, because whether the server is up is real state.
        */
        <div className="project-tools" onClick={(e) => e.stopPropagation()}>
          <button className="tool" onClick={() => openFilesPanel(project.id)}>
            Files
          </button>
          <button className="tool" onClick={() => openNotionPanel(project.id)}>
            Tasks
          </button>
          <button
            className="tool"
            title="Bug reports from this project's Discord forum"
            onClick={() => openDiscordPanel(project.id)}
          >
            Reports
          </button>
          <button
            className={`tool${rojoRunning ? ' tool--on' : ''}${rojoStatus === 'error' ? ' tool--bad' : ''}`}
            title={
              rojoStatus === 'error'
                ? (rojoState?.message ?? 'Rojo failed — right-click for the log')
                : `${rojoRunning ? 'Stop' : 'Start'} the Rojo server on port ${rojoPort}\nRight-click for output`
            }
            onClick={() => void toggleRojo(project.id)}
            onContextMenu={(e) => {
              e.preventDefault()
              openRojoPanel(project.id)
            }}
          >
            {rojoRunning && <span className="tool-dot" />}
            {rojoRunning ? `Rojo :${rojoPort}` : 'Rojo'}
          </button>
          <button
            className="tool"
            title="Open this project in Roblox Studio"
            onClick={() => void openInStudio(project.id)}
          >
            Studio
          </button>
          {/*
            No Config here. It is the ⚙ on the row above and an entry in the
            right-click menu, and a sixth shortcut was the one that pushed this
            row past the width of a normal sidebar.
          */}
        </div>
      )}

      {!collapsed && (
        <div className="project-terminals">
          {visibleTerminals.map((t) => (
            <TerminalRow key={t.id} term={t} projectName={project.name} />
          ))}
        </div>
      )}
    </div>
  )
}

/** Creative questions waiting in this project, whichever session asked. */
function QuestionsChip({ projectId }: { projectId: string }): JSX.Element | null {
  const count = useCreative((s) => openQuestions(s.items[projectId]).length)
  if (count === 0) return null
  return (
    <span className="team-chip ask-chip" title="Answer them in any of this project’s sessions">
      {count === 1 ? '1 question' : `${count} questions`}
    </span>
  )
}

/** Who else is in this project, on its row, whether or not it is unfolded. */
function TeamChip({ projectId }: { projectId: string }): JSX.Element | null {
  const team = useTeam()
  const here = useMemo(() => colleaguesOn(team, projectId).filter(isPresent), [team, projectId])
  if (here.length === 0) return null
  const rojo = here.some((c) => c.project.rojo?.studioConnected)
  return (
    <span
      className={`team-chip${rojo ? ' team-chip--rojo' : ''}`}
      title={here
        .map((c) => `${c.member.name}: ${describeActivity(c.project)}${c.project.rojo?.studioConnected ? ', Rojo connected' : ''}`)
        .join('\n')}
      onClick={(e) => {
        e.stopPropagation()
        openTeamPanel()
      }}
    >
      {here.length === 1 ? here[0].member.name : `${here.length} here`}
      {rojo ? ' · Rojo' : ''}
    </span>
  )
}

export function Sidebar(): JSX.Element {
  const projects = useStore((s) => s.projects)
  const terminals = useStore((s) => s.terminals)
  const statuses = useStore((s) => s.statuses)
  const width = useStore((s) => s.settings.sidebarWidth)
  const addProjects = useStore((s) => s.addProjects)
  const moveProject = useStore((s) => s.moveProject)
  const updateSettings = useStore((s) => s.updateSettings)
  const setModal = useStore((s) => s.setModal)
  const groups = useStore((s) => s.groups)
  const setProjectGroup = useStore((s) => s.setProjectGroup)
  const toggleGroup = useStore((s) => s.toggleGroup)
  const deleteGroup = useStore((s) => s.deleteGroup)
  const moveGroup = useStore((s) => s.moveGroup)
  const [filter, setFilter] = useState('')
  /** What is being dragged, so drop targets know whether to light up. */
  const [dragging, setDragging] = useState<'project' | 'group' | null>(null)
  const [dropGroup, setDropGroup] = useState<string | null>(null)
  const dragId = useRef<string | null>(null)
  const dragGroupId = useRef<string | null>(null)
  const openMenu = useMenu((s) => s.open)

  // A drag can end anywhere, including outside the window, so the end is heard
  // on the document rather than on whichever target it was over.
  useEffect(() => {
    const end = (): void => {
      setDragging(null)
      setDropGroup(null)
      dragId.current = null
      dragGroupId.current = null
    }
    document.addEventListener('dragend', end)
    return () => document.removeEventListener('dragend', end)
  }, [])

  const normalized = filter.trim().toLowerCase()
  const matches = useMemo(() => {
    if (!normalized) return projects
    const groupHit = new Set(
      groups.filter((g) => g.name.toLowerCase().includes(normalized)).map((g) => g.id)
    )
    return projects.filter(
      (p) =>
        (p.groupId !== null && groupHit.has(p.groupId)) ||
        p.name.toLowerCase().includes(normalized) ||
        p.path.toLowerCase().includes(normalized) ||
        terminals.some(
          (t) => t.projectId === p.id && t.title.toLowerCase().includes(normalized)
        )
    )
  }, [projects, groups, terminals, normalized])

  const loose = matches.filter((p) => p.groupId === null)
  // While filtering, a group with nothing matching gets out of the way.
  const shownGroups = normalized
    ? groups.filter((g) => matches.some((p) => p.groupId === g.id))
    : groups

  const renderProject = (p: Project): JSX.Element => (
    <ProjectGroup
      key={p.id}
      project={p}
      filter={normalized}
      onDragStart={(id) => {
        dragId.current = id
        setDragging('project')
      }}
      onDropOn={(targetId, before) => {
        if (dragId.current) moveProject(dragId.current, targetId, before)
        dragId.current = null
        setDragging(null)
      }}
    />
  )

  function groupMenu(e: React.MouseEvent, group: SidebarGroup, count: number): void {
    openMenu(e, [
      { label: 'Rename group…', onClick: () => setModal({ kind: 'group', groupId: group.id }) },
      { label: group.collapsed ? 'Expand' : 'Collapse', onClick: () => toggleGroup(group.id) },
      { separator: true },
      {
        label: 'Delete group',
        hint: count ? `its ${count} project${count === 1 ? '' : 's'} stay` : undefined,
        danger: true,
        onClick: () => deleteGroup(group.id)
      }
    ])
  }

  function startResize(e: React.MouseEvent): void {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = width
    const onMove = (ev: MouseEvent): void => {
      const next = Math.min(520, Math.max(180, startWidth + ev.clientX - startX))
      updateSettings({ sidebarWidth: next })
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.classList.remove('resizing')
    }
    document.body.classList.add('resizing')
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-head">
        <input
          className="search"
          placeholder="Filter projects…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button
          className="icon-btn"
          title="New group"
          onClick={() => setModal({ kind: 'group' })}
        >
          📁
        </button>
        <button
          className="icon-btn"
          title="Add project folder  (Ctrl+Shift+N)"
          onClick={() => void addProjects()}
        >
          +
        </button>
      </div>

      <div
        className="project-list"
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return
          openMenu(e, [
            { label: 'New group…', onClick: () => setModal({ kind: 'group' }) },
            { label: 'Add project folder…', onClick: () => void addProjects() }
          ])
        }}
      >
        {projects.length === 0 && groups.length === 0 ? (
          <div className="sidebar-empty">
            <p>No projects yet.</p>
            <button className="btn" onClick={() => void addProjects()}>
              Add a folder
            </button>
          </div>
        ) : normalized && matches.length === 0 ? (
          <div className="sidebar-empty">
            <p>Nothing matches “{filter}”.</p>
          </div>
        ) : null}

        {shownGroups.map((g) => {
          const inside = matches.filter((p) => p.groupId === g.id)
          const total = projects.filter((p) => p.groupId === g.id).length
          const open = !g.collapsed || Boolean(normalized)
          const running = terminals.filter(
            (t) => statuses[t.id] === 'running' && projects.some((p) => p.id === t.projectId && p.groupId === g.id)
          ).length
          return (
            <div
              key={g.id}
              className={`folder${open ? ' folder--open' : ''}${dropGroup === g.id ? ' folder--drop' : ''}`}
            >
              <div
                className="folder-row"
                draggable
                onClick={() => toggleGroup(g.id)}
                onContextMenu={(e) => groupMenu(e, g, total)}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  dragGroupId.current = g.id
                  setDragging('group')
                }}
                onDragOver={(e) => {
                  if (!dragging) return
                  e.preventDefault()
                  setDropGroup(g.id)
                }}
                onDragLeave={() => setDropGroup((cur) => (cur === g.id ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault()
                  setDropGroup(null)
                  if (dragId.current) {
                    setProjectGroup(dragId.current, g.id)
                  } else if (dragGroupId.current) {
                    const rect = e.currentTarget.getBoundingClientRect()
                    moveGroup(dragGroupId.current, g.id, e.clientY < rect.top + rect.height / 2)
                  }
                  dragId.current = null
                  dragGroupId.current = null
                  setDragging(null)
                }}
                title={`${g.name} — drop a project here to move it in; right-click for options`}
              >
                <span className={`chevron${open ? ' chevron--open' : ''}`}>▸</span>
                <span className="folder-icon">{open ? '📂' : '📁'}</span>
                <span className="folder-name">{g.name}</span>
                {running > 0 && <span className="folder-running">{running} running</span>}
                <span className="folder-count">{total}</span>
              </div>
              {open && (
                <div className="folder-body">
                  {inside.map(renderProject)}
                  {total === 0 && (
                    <div className="folder-empty">Empty — drag projects here</div>
                  )}
                </div>
              )}
            </div>
          )
        })}

        {loose.map(renderProject)}

        {/* Somewhere to drop a project to take it out of its group, even when
            nothing else is ungrouped to drop it beside. */}
        {dragging === 'project' && groups.length > 0 && (
          <div
            className={`folder-out${dropGroup === '' ? ' folder-out--on' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setDropGroup('')
            }}
            onDragLeave={() => setDropGroup(null)}
            onDrop={(e) => {
              e.preventDefault()
              if (dragId.current) setProjectGroup(dragId.current, null)
              dragId.current = null
              setDropGroup(null)
              setDragging(null)
            }}
          >
            Drop here to take it out of its group
          </div>
        )}
      </div>

      <div className="sidebar-foot">
        <button className="foot-btn" onClick={() => openIdeasPanel()} title="Game ideas">
          💡 Ideas
        </button>
        <button className="foot-btn" onClick={() => openWatchPanel()} title="Watch a YouTube video">
          ▶ Watch
        </button>
        <button
          className="foot-btn"
          onClick={() => openRadarPanel()}
          title="What game developers are talking about today"
        >
          📡 Radar
        </button>
        <button className="foot-btn" onClick={() => openHunterPanel()} title="Find growing games and track your own">
          🎯 Hunter
        </button>
        <button className="foot-btn" onClick={() => openTeamPanel()} title="Teammates, their Rojo and their chats">
          👥 Team
        </button>
        <button
          className="foot-btn"
          onClick={() => setModal({ kind: 'embed' })}
          title="Dock a running application into a tab"
        >
          ⬚ Dock
        </button>
      </div>
      <div className="sidebar-foot">
        <button className="foot-btn" onClick={() => setModal({ kind: 'presets' })}>
          ⚡ Presets
        </button>
        <button
          className="foot-btn"
          onClick={() => setModal({ kind: 'transfer' })}
          title="Move this setup to another computer"
        >
          ⇄ Transfer
        </button>
        <button className="foot-btn" onClick={() => setModal({ kind: 'settings' })}>
          ⚙ Settings
        </button>
      </div>

      <div className="sidebar-resizer" onMouseDown={startResize} />
    </aside>
  )
}
