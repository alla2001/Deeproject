/** Types shared between the main process, the preload bridge and the renderer. */

export type PtyStatus = 'stopped' | 'starting' | 'running' | 'exited'

/** A shell that can host a terminal session. */
export interface ShellInfo {
  id: string
  label: string
  exe: string
  /** Args used when no command should run (plain interactive shell). */
  plainArgs: string[]
  /** How to wrap a command so the shell runs it and then stays alive. */
  commandMode: 'powershell' | 'cmd' | 'posix' | 'wsl'
  icon: string
}

/** A one-click way to start a terminal (e.g. "Claude — Resume"). */
export interface LaunchPreset {
  id: string
  label: string
  emoji: string
  /** null means "just open the shell". */
  command: string | null
  color: string | null
  /** Shown on project rows as a quick-launch button. */
  pinned: boolean
  builtin: boolean
}

export interface Project {
  id: string
  name: string
  path: string
  color: string
  emoji: string
  backgroundImage: string | null
  backgroundOpacity: number
  backgroundBlur: number
  order: number
  collapsed: boolean
  /** The sidebar group this project sits in, or null for none. */
  groupId: string | null
  createdAt: number
  lastOpenedAt: number | null
  /** Rojo dev-server configuration for this folder. */
  rojo: RojoConfig
  /** Roblox place this folder builds into. */
  roblox: RobloxConfig
  /** Notion database or page holding this project's tasks. */
  notion: NotionConfig
  /** Discord forum channel holding this project's bug reports. */
  discord: DiscordConfig
  /** Standing agent that works new bug reports into tasks. */
  triage: TriageConfig
  /** What teammates can see of this project. */
  team: ProjectTeamConfig
}

export interface RojoConfig {
  /** Path to a *.project.json, relative to the project folder or absolute. */
  projectFile: string | null
  port: number
  /** Override the `rojo` executable for this project. */
  binary: string | null
  /** Start the server as soon as the app launches. */
  autoStart: boolean
}

export interface RobloxCreator {
  type: 'user' | 'group'
  /** Numeric user or group id that will own uploaded assets. */
  id: string
}

export interface RobloxConfig {
  /** Local .rbxl / .rbxlx to open in Studio. */
  placeFile: string | null
  /** Cloud place opened through Studio's command line. */
  placeId: string | null
  universeId: string | null
  /** Cached experience name, used to recognise an already-open Studio window. */
  placeName: string | null
  /** Who owns assets uploaded from this project. */
  creatorType: 'user' | 'group'
  creatorId: string | null
}

export interface RobloxUploadResult {
  ok: boolean
  /** File name, so a batch upload can be reported per item. */
  file: string
  assetId?: string
  assetType?: string
  error?: string
}

export interface DiscordConfig {
  /** Forum channel link or id holding this project's bug reports. */
  channel: string | null
  /** Cached channel name for the panel header. */
  channelName: string | null
}

/**
 * Standing instruction to look at incoming bug reports before you do.
 *
 * A player's report is usually low on signal — "the UI comes behind settings"
 * — and turning that into something actionable means reading it properly and
 * then searching the code that would produce it. That is work a session with
 * the repo in front of it can do unattended, and it is the work that piles up.
 */
export interface TriageConfig {
  enabled: boolean
  /** Minutes between checks of the forum. */
  intervalMinutes: number
  /**
   * Withhold the agent's ability to write to Discord, so a run can only file
   * its findings on the board for you to read. Enforced by the tool server
   * rather than asked for in the prompt.
   */
  draft: boolean
  /** What the agent is asked to do. `{id}` is replaced with the report's id. */
  prompt: string
  /** The command that runs it. Must be a non-interactive Claude invocation. */
  command: string
  /** Reports already handled, so nothing is triaged twice. */
  seen: string[]
}

export type TriageRunStatus = 'running' | 'done' | 'failed'

/** One triage attempt against one report. */
export interface TriageRun {
  id: string
  projectId: string
  reportId: string
  reportTitle: string
  status: TriageRunStatus
  startedAt: number
  finishedAt: number | null
  /** What the agent printed, trimmed to something a panel can hold. */
  output: string
  error: string | null
}

export interface DiscordTag {
  id: string
  name: string
  emoji: string | null
}

export interface DiscordPost {
  id: string
  title: string
  /** Tag names, resolved from the forum's tag list. */
  tags: string[]
  tagIds: string[]
  excerpt: string
  author: string | null
  messageCount: number
  createdAt: number | null
  archived: boolean
  url: string | null
  image: string | null
}

export interface DiscordReply {
  author: string
  content: string
  at: number | null
}

/** One report in full, as shown when a post is expanded. */
export interface DiscordDetail {
  ok: boolean
  title: string
  body: string
  author: string | null
  attachments: string[]
  replies: DiscordReply[]
  error?: string
}

export interface DiscordBoard {
  ok: boolean
  channelName: string | null
  tags: DiscordTag[]
  posts: DiscordPost[]
  error: string | null
}

export interface NotionConfig {
  /** Notion URL or raw id; resolved to a database or page on first use. */
  target: string | null
  /** Cached resolution so we don't probe on every open. */
  kind: 'database' | 'page' | null
}

export interface TerminalConfig {
  id: string
  projectId: string
  title: string
  /** When true, the title tracks the OS-reported terminal title. */
  autoTitle: boolean
  emoji: string
  color: string
  backgroundImage: string | null
  backgroundOpacity: number
  backgroundBlur: number
  /** null = inherit from settings. */
  fontSize: number | null
  /** Working directory; defaults to the project path. */
  cwd: string
  command: string | null
  presetId: string | null
  shellId: string | null
  /** Terminal colour theme for this tab only; null follows Settings. */
  themeId: string | null
  /**
   * Paused terminals keep their tab and settings but hold no process and no
   * xterm instance, so they cost nothing until resumed.
   */
  paused: boolean
  createdAt: number
}

export interface AppSettings {
  fontFamily: string
  fontSize: number
  lineHeight: number
  cursorStyle: 'block' | 'bar' | 'underline'
  cursorBlink: boolean
  scrollback: number
  defaultShellId: string | null
  /** Re-launch every saved terminal when the app starts. */
  autoStartTerminals: boolean
  confirmOnCloseRunning: boolean
  sidebarWidth: number
  /** App colour theme id; see shared/themes.ts. */
  appTheme: string
  /** Terminal colour theme id, or 'match' to pair with the app theme. */
  terminalTheme: string
  /**
   * Start Claude sessions in Claude Code's ANSI theme, so its output is drawn
   * with the terminal's palette instead of Claude's own fixed colours.
   */
  claudeUsesTerminalColors: boolean
  sidebarVisible: boolean
  copyOnSelect: boolean
  rightClickPaste: boolean
  /** Global default background applied to terminals that have none. */
  defaultBackgroundImage: string | null
  defaultBackgroundOpacity: number
  defaultBackgroundBlur: number
  editorCommand: string
  /** Default `rojo` executable when a project doesn't override it. */
  rojoBinary: string
  /** First port handed to a new project; each new project takes the next free one. */
  rojoBasePort: number
  /** Editor preferences for the built-in code editor. */
  editorFontSize: number
  editorTabSize: number
  editorWordWrap: boolean
  editorMinimap: boolean
  /** Poll interval for terminal resource stats, in ms. 0 disables monitoring. */
  statsIntervalMs: number
  /**
   * How long a running terminal must stay quiet before it is flagged as wanting
   * you. 0 turns the whole thing off, bell included.
   */
  attentionIdleMs: number
  /** Also raise a Windows notification, not just the in-app marker. */
  attentionNotify: boolean
  /**
   * Closing the window puts Deeproject in the notification area instead of
   * quitting, so terminals keep running and can still report back. Off means
   * the close button ends everything, as it used to.
   */
  runInBackground: boolean
  /**
   * Replicate model used for image generation, as owner/name. Configurable
   * because model names there come and go, and a wrong one should be a setting
   * to change rather than a rebuild.
   */
  imageModel: string
  /**
   * Give interactive Claude sessions a browser they can drive, shown in a
   * panel. Never given to the unattended agents, whatever this says.
   */
  browserToolsEnabled: boolean
  /**
   * Give interactive sessions the mouse, keyboard and screen. Off by default,
   * and it still needs arming per run — see `armDesktop`.
   */
  desktopToolsEnabled: boolean
  /** Arma Reforger install folder. Empty means find it through Steam. */
  armaGamePath: string
  /** Folder holding downloaded mods. Empty means the usual one under Documents. */
  armaModsPath: string
  /** What the radar is looking for. The editorial brief, in full. */
  radarBrief: string
  /** Read these subreddits for the trend radar. */
  radarSubreddits: string[]
  /** Run the radar once a day at this hour, local time. -1 never runs it. */
  radarHour: number
  /** How far back a run looks. */
  radarLookbackHours: number
  /** How many posts survive the arithmetic and reach the model. */
  radarCandidates: number
  /** The command that reads them. Must be a non-interactive Claude invocation. */
  radarCommand: string
  /** Notion integration token, encrypted at rest by the OS keystore. */
  notionTokenSet: boolean
  /** What teammates see you as. Empty means the Windows user name. */
  teamName: string
  /** Let a teammate stop the Rojo server running on this machine. */
  teamAllowRojoStop: boolean
  /** Microphone for dictation; null follows Windows. */
  voiceMicId: string | null
  /** Press Enter after dictating into a terminal. */
  voiceAutoSend: boolean
  /** Start Game Hunter's scanner with the app rather than with its panel. */
  gameHunterAutoStart: boolean
}

/**
 * Manifest at the root of a bundle folder. Conversation transcripts run to tens
 * of megabytes per project, so the bundle is a directory of real files rather
 * than one embedded document — which also lets a cloud drive sync it
 * incrementally instead of re-uploading everything on each export.
 */
export interface TransferBundle {
  kind: 'deeproject-bundle'
  version: number
  exportedAt: number
  /** Informational: which machine it came from. */
  machine: string
  /** User profile folder at export time, used to guess relocated paths. */
  home: string
  state: AppState
  layout: unknown
  /** idea id -> file names stored under images/<ideaId>/. */
  images: Record<string, string[]>
  /** project ids whose Claude transcripts are included under claude/<id>/. */
  conversations: string[]
}

/** A project path in a bundle, checked against this machine. */
export interface PathProbe {
  projectId: string
  name: string
  originalPath: string
  /** Where it will actually be used; may differ after relocation. */
  resolvedPath: string
  exists: boolean
  /** True when the app guessed this rather than the bundle providing it. */
  guessed: boolean
}

export interface BundleSummary {
  ok: boolean
  error?: string
  exportedAt?: number
  machine?: string
  projects?: PathProbe[]
  counts?: {
    projects: number
    terminals: number
    ideas: number
    videos: number
    images: number
  }
}

export interface WindowBounds {
  x: number | null
  y: number | null
  width: number
  height: number
  maximized: boolean
}

/** A game idea kept in the app rather than scattered across notes apps. */
export interface GameIdea {
  id: string
  title: string
  body: string
  tags: string[]
  /** Absolute paths to images copied into the app's own store. */
  images: string[]
  pinned: boolean
  /** Optional link back to a project once an idea starts being built. */
  projectId: string | null
  createdAt: number
  updatedAt: number
}

/** A YouTube link saved for later, played in the Watch panel. */
export interface SavedVideo {
  id: string
  url: string
  title: string
  addedAt: number
}

/**
 * The renderer owns this document and writes it wholesale. Window bounds live
 * in a separate file because the main process writes those, and sharing one
 * file would let the two sides clobber each other.
 */
/** A folder in the sidebar that projects are grouped into. */
export interface SidebarGroup {
  id: string
  name: string
  collapsed: boolean
  order: number
}

export interface AppState {
  /** Bumped when a one-shot data migration is added; see store.ts. */
  schemaVersion: number
  projects: Project[]
  groups: SidebarGroup[]
  terminals: TerminalConfig[]
  presets: LaunchPreset[]
  settings: AppSettings
  ideas: GameIdea[]
  videos: SavedVideo[]
}

export interface PtyStartOptions {
  terminalId: string
  /** Lets the main process attach this project's task tools to a Claude session. */
  projectId: string | null
  /**
   * Token minted by the renderer before starting. Every event for this run is
   * tagged with it, so output from a previous run that is still in flight can
   * be discarded instead of bleeding into the restarted session.
   */
  runId: string
  cwd: string
  shellId: string | null
  command: string | null
  cols: number
  rows: number
}

export interface PtyDataEvent {
  terminalId: string
  runId: string
  data: string
  /** Total characters emitted by this run up to and including this chunk. */
  seq: number
}

export interface PtyStatusEvent {
  terminalId: string
  runId: string
  status: PtyStatus
  exitCode?: number
  signal?: number
  pid?: number
  /** Human readable failure reason when the session could not start. */
  error?: string
}

/** Aggregated resource use for one terminal's whole process tree. */
/**
 * What a terminal is doing, as far as the app can tell from its output and its
 * process tree — not the same thing as whether the shell is running.
 */
export type TerminalActivity =
  /** Nothing running, or running and yet to say anything. */
  | 'idle'
  /** Producing output, or burning CPU. */
  | 'busy'
  /** Was working and has stopped: finished, or waiting on you. */
  | 'waiting'

export interface TerminalAttention {
  activity: TerminalActivity
  /** It went quiet, rang, or exited, and has not been looked at since. */
  needsYou: boolean
  /** When it started wanting you. */
  since: number | null
  /** What raised it: the terminal rang, went quiet, or its process exited. */
  reason: 'bell' | 'quiet' | 'exited' | null
  /** Last few lines of output, for the sidebar tooltip and the notification. */
  tail: string
}

export interface TerminalStats {
  terminalId: string
  /** Percentage of total machine CPU, already divided by core count. */
  cpu: number
  /** Resident memory across the tree, in bytes. */
  memory: number
  /** Number of live processes in the tree. */
  processes: number
  /** Command name of the deepest/most recently started child, for display. */
  topProcess: string | null
  pid: number | null
  /** Milliseconds since the session started. */
  uptimeMs: number
}

export type RojoStatus = 'stopped' | 'starting' | 'running' | 'error'

export interface RojoState {
  projectId: string
  status: RojoStatus
  port: number
  pid: number | null
  /** Populated when status is 'error'. */
  message: string | null
  startedAt: number | null
}

export interface RojoLogEvent {
  projectId: string
  chunk: string
}

export interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  size: number
  modified: number
}

export interface ReadFileResult {
  ok: boolean
  path: string
  content: string
  /** Detected from the extension; drives Monaco's syntax highlighting. */
  language: string
  /** Set when the file was refused (too large, binary, missing). */
  error: string | null
  /** mtime at read time, used to detect external edits before saving. */
  modified: number
}

/** Notion's palette name for a select option, e.g. "yellow" or "default". */
export type NotionColor = string

export interface NotionOption {
  name: string
  color: NotionColor
}

/** An editable column on the board: a status, select or multi-select property. */
export interface NotionField {
  name: string
  type: 'status' | 'select' | 'multi_select'
  options: NotionOption[]
}

export interface NotionTask {
  id: string
  title: string
  done: boolean
  /** Name of the primary status/select value, when the source has one. */
  status: string | null
  url: string | null
  lastEdited: number | null
  /**
   * Chosen option names per property. Single-valued properties hold at most one
   * entry, so one shape covers select, status and multi-select alike.
   */
  values: Record<string, string[]>
}

export interface NotionBoard {
  ok: boolean
  kind: 'database' | 'page' | null
  title: string | null
  tasks: NotionTask[]
  /** Options for the primary status property, when the source is a database. */
  statusOptions: string[]
  /** Every editable select-ish column, in the order Notion reports them. */
  fields: NotionField[]
  error: string | null
}

export interface NotionTaskPatch {
  title?: string
  done?: boolean
  status?: string
  /** Property name -> option names. An empty array clears the property. */
  values?: Record<string, string[]>
  /**
   * Text added to the end of the task's page as new blocks. Never replaces what
   * is already there: a patch that could silently drop someone's write-up is
   * not something to hand an agent.
   */
  appendBody?: string
}

/** A task to create. Same fields as a patch, plus a title that is required. */
export interface NotionTaskDraft extends Omit<NotionTaskPatch, 'appendBody'> {
  title: string
  /** Written under the new task as its page content. */
  body?: string
}

/** One post as Reddit reports it. */
export interface RedditPost {
  id: string
  subreddit: string
  title: string
  body: string
  author: string
  ups: number
  comments: number
  createdAt: number
  flair: string | null
  url: string
  isLink: boolean
}

/** A post with the arithmetic done, as handed to the model. */
export interface RedditCandidate extends RedditPost {
  ageHours: number
  upsPerHour: number
  commentsPerHour: number
  /** Comments per upvote: argument rather than agreement. */
  discussionRatio: number
  heat: number
}

/** One thing the radar thinks is worth your attention today. */
export interface RadarSignal {
  title: string
  /** Why it is moving, in the radar's words rather than the poster's. */
  why: string
  /** What a developer could take from it. The reason the entry exists at all. */
  takeaway: string
  subreddit: string
  ups: number
  comments: number
  url: string
}

export interface RadarTrend {
  theme: string
  direction: 'rising' | 'steady' | 'fading'
  evidence: string
  /** The posts it was read from, so a claim can be checked. */
  sources: string[]
}

export interface RadarIdea {
  idea: string
  rationale: string
}

/** One day's reading of the subreddits. */
export interface RadarDigest {
  /** YYYY-MM-DD, and the name it is stored under. */
  date: string
  generatedAt: number
  /** A sentence on the day as a whole. */
  summary: string
  signals: RadarSignal[]
  trends: RadarTrend[]
  ideas: RadarIdea[]
  /** How much was read to produce this, so the digest can be honest about it. */
  postsConsidered: number
  candidates: number
  subreddits: string[]
  /** Subreddits that could not be read this run. */
  errors: string[]
  /**
   * Everything that reached the model, in the order it was ranked. Kept so the
   * digest can be argued with: what was left out is as much a judgement as
   * what was chosen, and without this there is no way to see it.
   */
  pool: RadarPoolItem[]
}

/** A post the radar read but did not necessarily write about. */
export interface RadarPoolItem {
  title: string
  subreddit: string
  ups: number
  comments: number
  url: string
}

export type RadarRunStatus = 'collecting' | 'thinking' | 'done' | 'failed'

export interface RadarRun {
  status: RadarRunStatus
  startedAt: number
  finishedAt: number | null
  /** What it is doing now, so the panel can say so while it works. */
  note: string
  error: string | null
}

/** What the Arma Reforger tools can see on this machine. */
export interface ArmaStatus {
  gameDir: string | null
  modsDirs: string[]
  sources: { id: string; kind: 'vanilla' | 'mod'; paks: number; megabytes: number }[]
}

/** A window on this machine, as desktop control sees it. */
export interface DesktopWindow {
  hwnd: number
  title: string
  exe: string
  className: string
  /** Whether this window currently holds the keyboard. */
  focused: boolean
}

/** A top-level window on this machine, as offered by the embed picker. */
export interface EmbedCandidate {
  /** Win32 HWND, as a plain number. Only valid for this run of the app. */
  hwnd: number
  pid: number
  title: string
  /** Win32 window class; used to spot shells and UWP frames. */
  className: string
  /** Full path of the owning executable, or '' when it can't be read. */
  exe: string
  /** Set when this window is known not to survive reparenting. */
  unsupported: string | null
}

export interface EmbedState {
  hwnd: number
  pid: number
  title: string
  exe: string
  /** False once the window has gone away on its own. */
  alive: boolean
}

export interface EmbedAttachResult {
  ok: boolean
  state?: EmbedState
  error?: string
}

/** Panel rectangle in physical pixels, relative to our window's client area. */
export interface EmbedBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface PtyAttachResult {
  status: PtyStatus
  runId: string
  /** Replay of everything the session has produced (capped ring buffer). */
  buffer: string
  /**
   * Sequence number at the end of `buffer`. The renderer discards any data
   * event with `seq <= this`, so a reattach can't duplicate or drop output.
   */
  seq: number
  pid?: number
  exitCode?: number
}

// ---- team ------------------------------------------------------------------

export interface ProjectTeamConfig {
  /** Off until turned on here: nothing about a project leaves unasked. */
  shared: boolean
  /** Ties two copies together when their git remote or experience cannot. */
  key: string | null
}

/** A Rojo server as teammates see it. */
export interface RojoPresence {
  port: number
  /** Roblox Studio is attached to it right now, not merely able to be. */
  studioConnected: boolean
  /** Started outside Deeproject, for instance by typing `rojo serve`. */
  external: boolean
}

/** One Claude session in a shared project. */
export interface TeamSession {
  id: string
  title: string
  /** A prompt is being worked on right now. */
  working: boolean
  lastPrompt: string | null
  promptAt: number | null
}

export interface TeamProject {
  /** Everything this copy can be recognised by; see `sameProject`. */
  keys: string[]
  name: string
  /** At least one terminal is running in it. */
  open: boolean
  sessions: TeamSession[]
  rojo: RojoPresence | null
}

export interface TeamMember {
  id: string
  name: string
  online: boolean
  lastSeen: number
  allowRojoStop: boolean
  projects: TeamProject[]
}

/** A teammate's Claude conversation, described without its contents. */
export interface TeamChat {
  id: string
  memberId: string
  memberName: string
  mine: boolean
  keys: string[]
  project: string
  sessionId: string
  title: string
  lastPrompt: string | null
  updatedAt: number
  bytes: number
}

export type TeamStatus = 'off' | 'connecting' | 'online' | 'offline'

export interface TeamState {
  status: TeamStatus
  error: string | null
  me: string
  relay: string | null
  members: TeamMember[]
  chats: TeamChat[]
  /** Your own shared projects, as teammates see them, by project id. */
  mine: Record<string, TeamProject>
  /** Keys for every project here, so a teammate's can be matched to yours. */
  keysByProject: Record<string, string[]>
}

export interface TeamChatEntry {
  role: 'user' | 'assistant' | 'tool'
  text: string
  at: number | null
}

// ---- creative questions and decisions --------------------------------------

export interface CreativeItem {
  id: string
  status: 'open' | 'decided' | 'skipped'
  /** The session it belongs to; null when nobody's terminal asked. */
  terminalId: string | null
  askedAt: number
  title: string
  question: string
  why?: string
  evidence?: string
  /** The work that waits on it. */
  blocks?: string
  images?: string[]
  /** Claude's own thoughts, kept back until the developer has written theirs. */
  ideas?: string[]
  recommendation?: string
  answer?: string
  answeredAt?: number
  /** When the session was handed the answer. */
  deliveredAt?: number
  reasoning?: string
  player_experience?: string
  alternatives?: string
  expected?: string
  result?: string
  earlier?: { answer: string; until: number; whyChanged: string }[]
}

/** A null answer means the developer skipped the question. */
export interface CreativeAnswer {
  id: string
  answer: string | null
}

export type CreativeDelivery = 'now' | 'when-done' | 'next-message'

// ---- project analytics -----------------------------------------------------

export interface AnalyticsDay {
  date: string
  dau?: number
  /** Average session length, in minutes. */
  session?: number
  /** Share of new players back the next day, 0 to 1. */
  d1?: number
  revenue?: number
  visits?: number
}

export interface ProjectAnalytics {
  ok: boolean
  error: string | null
  name: string | null
  ccu: number | null
  /** Against the same time yesterday, when a sample from then exists. */
  ccuDelta: number | null
  visits: number | null
  favorites: number | null
  /** 0 to 1. */
  likes: number | null
  at: number
  /** [unix seconds, players] */
  history: [number, number][]
  daily: AnalyticsDay[]
  dailySource: 'roblox' | 'game-hunter' | null
  /** Why the private numbers are missing, when they are. */
  dailyNote: string | null
}

export interface PortfolioGame {
  universeId: string
  placeId: string
  name: string
}

// ---- game hunter -----------------------------------------------------------

export type HunterStatus = 'stopped' | 'installing' | 'starting' | 'running' | 'error'

export interface HunterState {
  status: HunterStatus
  message: string | null
  url: string | null
  scanning: boolean
  /** Running on its own, started outside Deeproject. */
  external: boolean
  /** An existing copy whose history can be brought in. */
  importFrom: string | null
}

// ---- dictation -------------------------------------------------------------

export interface VoiceState {
  /** Where the model is coming from, or null when it has to be downloaded. */
  model: 'handy' | 'downloaded' | null
  /** 0 to 1 while downloading. */
  downloading: number | null
  error: string | null
}
