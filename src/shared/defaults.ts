import type {
  AppSettings,
  DiscordConfig,
  LaunchPreset,
  NotionConfig,
  ProjectTeamConfig,
  RobloxConfig,
  RojoConfig,
  TriageConfig,
  WindowBounds
} from './types'

/**
 * Current data schema. Bump this when adding a one-shot migration in store.ts.
 *  2 — move terminals off PowerShell onto cmd.exe (Claude's TUI needs it).
 */
export const SCHEMA_VERSION = 2

/** Accent palette offered in the colour picker. */
export const PALETTE = [
  '#7c8cff', // indigo
  '#8b5cf6', // violet
  '#d946ef', // fuchsia
  '#f43f5e', // rose
  '#f97316', // orange
  '#eab308', // amber
  '#22c55e', // green
  '#14b8a6', // teal
  '#38bdf8', // sky
  '#64748b'  // slate
]

export const EMOJI_CHOICES = [
  '🤖', '🧠', '⚡', '🔨', '🚀', '🔥', '💻', '🐍', '🦀', '🟩',
  '📦', '🧪', '🐛', '🔒', '🌐', '📊', '🎨', '🎮', '🎬', '🎧',
  '📝', '📁', '⭐', '💎', '🌙', '☀️', '🌊', '🍀', '🍕', '☕'
]

/**
 * Where the radar reads.
 *
 * Three kinds of place, on purpose. The craft subreddits are where developers
 * explain what they did; the show-and-critique ones are where players say what
 * they actually think of it, which is the harder thing to hear; and the Roblox
 * ones are the platform these projects ship on. Editable — this is a starting
 * point, not a claim about which communities matter.
 */
export const DEFAULT_RADAR_SUBREDDITS = [
  'gamedev',
  'GameDevelopment',
  'IndieDev',
  'indiegames',
  'solodevelopment',
  'gamedesign',
  'truegamedev',
  'DestroyMyGame',
  'playmygame',
  'gamedevscreens',
  'IndieGaming',
  'roblox_gamedev',
  'robloxgamedev',
  'RobloxDevelopers',
  'Unity3D',
  'godot',
  'proceduralgeneration',
  'gamephysics',
  'IndieGameDevs'
]

/**
 * What the radar is looking for.
 *
 * Editable, because "interesting" is personal and the first honest run made
 * that obvious: pointed at game development generally, it came back with
 * funding rounds, layoffs and wishlist economics — all real, none of it any use
 * to someone trying to decide what to build next. This brief aims it at the
 * thing a developer can actually act on: a mechanic, a system, an idea worth
 * borrowing.
 *
 * The last line is the test the whole digest is judged against. Everything else
 * is elaboration on it.
 */
export const DEFAULT_RADAR_BRIEF = `Look for things worth borrowing: mechanics, systems, game ideas and design solutions that could inspire or improve a game I am building.

Promote:
- a mechanic or system shown or explained in enough detail to understand how it works
- an unusual interaction, control scheme, camera, or physical and tactile system
- a game concept or premise doing something structurally different
- a clever answer to a design problem: pacing, onboarding, difficulty, co-op roles, progression, tutorialisation
- prototypes and experiments people are showing off, especially ones the comments find surprising
- game feel and juice breakdowns — what makes an action satisfying, and how it was built
- players describing what they loved about a moment or system in enough detail to reverse-engineer it

Ignore entirely, however popular:
- funding, layoffs, studio business, publishing deals, industry politics
- marketing, wishlists, store pages, launch numbers, revenue, monetisation
- engine drama, AI policy arguments, community meta-discussion
- career, hiring and portfolio questions
- bare screenshots and art with nothing to learn about how the thing works or plays
- release announcements whose whole content is that a game is out

Many of these posts are videos or screenshots with no text body. Judge those on the title and on what the comments are reacting to — a clip of a mechanic people are excited by is exactly what I want, while a pretty landscape with nothing behind it is not.

The test for including anything: could I look at this and come away with something to try in my own game? If not, leave it out.`

export const DEFAULT_SETTINGS: AppSettings = {
  fontFamily: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace",
  fontSize: 13,
  lineHeight: 1.2,
  cursorStyle: 'bar',
  cursorBlink: true,
  scrollback: 10000,
  defaultShellId: null,
  autoStartTerminals: false,
  confirmOnCloseRunning: true,
  sidebarWidth: 260,
  appTheme: 'midnight',
  terminalTheme: 'match',
  claudeUsesTerminalColors: true,
  sidebarVisible: true,
  copyOnSelect: false,
  rightClickPaste: true,
  defaultBackgroundImage: null,
  defaultBackgroundOpacity: 0.18,
  defaultBackgroundBlur: 0,
  editorCommand: 'code',
  rojoBinary: 'rojo',
  rojoBasePort: 34872,
  editorFontSize: 13,
  editorTabSize: 2,
  editorWordWrap: false,
  editorMinimap: true,
  statsIntervalMs: 2500,
  // Long enough to sit through the pause between a model's tool calls, short
  // enough that a finished session is noticed while you still care.
  attentionIdleMs: 6000,
  attentionNotify: true,
  runInBackground: true,
  imageModel: 'openai/gpt-image-1.5',
  // Both off. A session that can drive a browser or the desktop is a genuine
  // escalation over one that can edit files in a folder you chose, so it is
  // something you turn on deliberately rather than something you inherit.
  browserToolsEnabled: false,
  desktopToolsEnabled: false,
  armaGamePath: '',
  armaModsPath: '',
  radarBrief: DEFAULT_RADAR_BRIEF,
  radarSubreddits: DEFAULT_RADAR_SUBREDDITS,
  // Early enough to be waiting when you sit down, late enough that the previous
  // day is complete.
  radarHour: 8,
  // A day and a half: long enough that a post which took off overnight is still
  // caught, short enough that nothing shows up twice.
  radarLookbackHours: 36,
  radarCandidates: 110,
  radarCommand: 'claude -p --dangerously-skip-permissions',
  notionTokenSet: false,
  teamName: '',
  teamAllowRojoStop: true,
  voiceMicId: null,
  voiceAutoSend: false,
  gameHunterAutoStart: false
}

/** Rojo's own default port; each new project is offered the next free one. */
export const DEFAULT_ROJO_PORT = 34872

export const DEFAULT_ROJO: RojoConfig = {
  projectFile: null,
  port: DEFAULT_ROJO_PORT,
  binary: null,
  autoStart: false
}

export const DEFAULT_ROBLOX: RobloxConfig = {
  placeFile: null,
  placeId: null,
  universeId: null,
  placeName: null,
  creatorType: 'user',
  creatorId: null
}

export const DEFAULT_NOTION: NotionConfig = {
  target: null,
  kind: null
}

export const DEFAULT_DISCORD: DiscordConfig = {
  channel: null,
  channelName: null
}

/**
 * What a triage run is asked to do.
 *
 * Written to push against the two ways this fails. It insists on evidence from
 * the source, because a plausible-sounding guess about someone else's bug is
 * worse than no triage at all — you would act on it. And it insists on saying
 * so when the report is too vague to place, rather than inventing a cause to
 * fill the field in.
 */
export const DEFAULT_TRIAGE_PROMPT = `A new bug report was filed for this project. Its id is {id}.

Read it in full with get_bug_report — the body, any attachments, and the replies. Then investigate it against this codebase.

Do not guess. Search the source for the code that would actually produce the behaviour described, and report file paths and line numbers you have really read. A player's description is usually vague; your job is to turn it into something specific.

Then call list_tasks to see the board's columns and their allowed options, and create_task with:
- a one-line diagnosis as the title
- a body holding: what the reporter saw, what you found in the code, the files and lines involved, how to reproduce it as best you can tell, and what you would change
- Status, Priority, Type and any other column the board has, chosen from its own options

If an open task already covers this, say so in the body and do not file a second one.

If the report is too vague to place — no repro, no platform, nothing in the code that matches — say that plainly in the task instead of inventing a cause. "Needs more information from the reporter, here is what to ask" is a useful result.

Finish by printing a two-line summary of what you filed.`

export const DEFAULT_TRIAGE: TriageConfig = {
  enabled: false,
  intervalMinutes: 15,
  // Writing to the board is reviewable; replying to your players is not.
  draft: true,
  prompt: DEFAULT_TRIAGE_PROMPT,
  // Non-interactive, and free to read the repo: a run that stops to ask for
  // approval while nobody is watching has done nothing at all.
  command: 'claude -p --dangerously-skip-permissions',
  seen: []
}

export const DEFAULT_TEAM: ProjectTeamConfig = {
  shared: false,
  key: null
}

export const DEFAULT_WINDOW: WindowBounds = {
  x: null,
  y: null,
  width: 1440,
  height: 900,
  maximized: false
}

/**
 * Built-in launch presets. `builtin` presets can be edited or unpinned but the
 * set is re-seeded (by id) on startup so a bad edit can't leave you stranded.
 */
export const BUILTIN_PRESETS: LaunchPreset[] = [
  {
    id: 'claude',
    label: 'Claude',
    emoji: '🤖',
    command: 'claude',
    color: '#d97757',
    pinned: true,
    builtin: true
  },
  {
    id: 'claude-resume',
    label: 'Claude — Resume',
    emoji: '⏪',
    command: 'claude --resume',
    color: '#7c8cff',
    pinned: true,
    builtin: true
  },
  {
    id: 'claude-continue',
    label: 'Claude — Continue last',
    emoji: '⏩',
    command: 'claude --continue',
    color: '#38bdf8',
    pinned: false,
    builtin: true
  },
  {
    id: 'claude-yolo',
    label: 'Claude — Skip permissions',
    emoji: '☠️',
    command: 'claude --dangerously-skip-permissions',
    color: '#f43f5e',
    pinned: true,
    builtin: true
  },
  {
    id: 'claude-resume-yolo',
    label: 'Claude — Resume + skip permissions',
    emoji: '💀',
    command: 'claude --resume --dangerously-skip-permissions',
    color: '#f97316',
    pinned: false,
    builtin: true
  },
  {
    id: 'shell',
    label: 'Shell',
    emoji: '💻',
    command: null,
    color: '#64748b',
    pinned: true,
    builtin: true
  }
]
