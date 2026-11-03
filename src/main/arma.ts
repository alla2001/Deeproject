import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import type { ArmaStatus } from '@shared/types'
import { loadState } from './store'
import { indexPak, readEntry, type PakEntry } from './pak'

/**
 * Arma Reforger's data, readable by a session: the base game and every mod on
 * this machine, through their `.pak` archives.
 *
 * A source is one addon — the base game, or one mod folder — and is always
 * read whole. That is the point of this module more than anything else in it:
 * PakCLI opened the first archive of a source and stopped, and the base game's
 * scripts all live in the eighth.
 */

export interface ArmaSource {
  /** What a session types to name it: "vanilla", or the mod folder name. */
  id: string
  kind: 'vanilla' | 'mod'
  dir: string
  paks: string[]
  bytes: number
}

/** File types worth searching as text. Prefabs and configs matter as much as scripts. */
const DEFAULT_SEARCH_EXTS = ['.c', '.conf', '.et']
const TEXT_EXTS = new Set([
  '.c', '.h', '.conf', '.et', '.layout', '.xml', '.json', '.txt', '.csv', '.layer', '.ent',
  '.st', '.emat', '.meta', '.gproj', '.styles', '.ct', '.acp', '.agr', '.ast', '.asi', '.aw', '.bt',
  '.pap', '.siga', '.sig', '.ptc', '.physmat', '.gamemat', '.fx', '.hlsl', '.edds.meta'
])

// ---- where things are -------------------------------------------------------

/**
 * Steam's library folders, from the registry's idea of where Steam lives.
 *
 * The game is almost never in the default library on a machine with more than
 * one drive, which is exactly this one, so every library is checked.
 */
function steamLibraries(): string[] {
  const roots = new Set<string>()
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
      encoding: 'utf8',
      windowsHide: true
    })
    const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/)
    if (m) roots.add(m[1].trim().replace(/\//g, '\\'))
  } catch {
    // Steam not installed, or no registry: fall back to the usual places.
  }
  roots.add('C:\\Program Files (x86)\\Steam')
  roots.add('C:\\Program Files\\Steam')

  const libraries = new Set<string>()
  for (const root of roots) {
    const vdf = join(root, 'steamapps', 'libraryfolders.vdf')
    if (!existsSync(vdf)) continue
    libraries.add(root)
    for (const m of readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) {
      libraries.add(m[1].replace(/\\\\/g, '\\'))
    }
  }
  return [...libraries]
}

let detectedGame: string | null | undefined

/** The game's install folder, from Settings if set, otherwise found through Steam. */
export function gameDir(): string | null {
  const configured = loadState().settings.armaGamePath?.trim()
  if (configured) return existsSync(join(configured, 'addons')) ? configured : null
  if (detectedGame === undefined) {
    detectedGame =
      steamLibraries()
        .map((lib) => join(lib, 'steamapps', 'common', 'Arma Reforger'))
        .find((dir) => existsSync(join(dir, 'addons'))) ?? null
  }
  return detectedGame
}

/**
 * Where downloaded mods sit, and where Workbench keeps its own.
 *
 * `documents` rather than a hardcoded profile path, because Documents is the
 * folder OneDrive most likes to move.
 */
export function modsDirs(): string[] {
  const configured = loadState().settings.armaModsPath?.trim()
  const candidates = configured
    ? [configured]
    : [
        join(app.getPath('documents'), 'My Games', 'ArmaReforger', 'addons'),
        join(app.getPath('documents'), 'My Games', 'ArmaReforgerWorkbench', 'addons')
      ]
  return candidates.filter((d) => existsSync(d))
}

function paksIn(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.pak') && !f.toLowerCase().startsWith('shaders'))
      .sort()
      .map((f) => join(dir, f))
  } catch {
    return []
  }
}

function size(files: string[]): number {
  return files.reduce((sum, f) => sum + statSync(f).size, 0)
}

/** Every source on this machine. Cheap: directory listings, no archive is opened. */
export function armaSources(): ArmaSource[] {
  const out: ArmaSource[] = []
  const game = gameDir()
  if (game) {
    // The base game is two addons, core and data; to a modder they are one
    // thing, and a class can be looked up without knowing which one has it.
    const paks = ['core', 'data'].flatMap((a) => paksIn(join(game, 'addons', a)))
    if (paks.length) out.push({ id: 'vanilla', kind: 'vanilla', dir: game, paks, bytes: size(paks) })
  }
  const seen = new Set<string>()
  for (const root of modsDirs()) {
    let dirs: string[] = []
    try {
      dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    } catch {
      continue
    }
    for (const name of dirs.sort()) {
      if (seen.has(name)) continue
      const dir = join(root, name)
      const paks = paksIn(dir)
      if (!paks.length) continue
      seen.add(name)
      out.push({ id: name, kind: 'mod', dir, paks, bytes: size(paks) })
    }
  }
  return out
}

export function armaAvailable(): boolean {
  return gameDir() !== null || modsDirs().length > 0
}

export function armaStatus(): ArmaStatus {
  return {
    gameDir: gameDir(),
    modsDirs: modsDirs(),
    sources: armaSources().map((s) => ({
      id: s.id,
      kind: s.kind,
      paks: s.paks.length,
      megabytes: Math.round(s.bytes / 1024 / 1024)
    }))
  }
}

/** Forget the detected install, so a changed setting or a new install is seen. */
export function resetArmaDetection(): void {
  detectedGame = undefined
}

// ---- indexes and text --------------------------------------------------------

/** Per-archive index, kept until the archive changes on disk. */
const indexes = new Map<string, { stamp: string; entries: PakEntry[] }>()

function entriesOf(source: ArmaSource): PakEntry[] {
  const all: PakEntry[] = []
  for (const pak of source.paks) {
    const st = statSync(pak)
    const stamp = `${st.size}:${st.mtimeMs}`
    let cached = indexes.get(pak)
    if (!cached || cached.stamp !== stamp) {
      cached = { stamp, entries: indexPak(pak) }
      indexes.set(pak, cached)
    }
    all.push(...cached.entries)
  }
  return all
}

/**
 * Decoded text of recently searched files.
 *
 * Search is the hot path and scripts are small, so a few hundred megabytes of
 * them stay decoded; the budget is what stops a search across world layers
 * from keeping all of them.
 */
const TEXT_BUDGET = 256 * 1024 * 1024
const texts = new Map<string, string>()
let textBytes = 0

function textOf(entry: PakEntry): string {
  const key = `${entry.pak}|${entry.offset}`
  const hit = texts.get(key)
  if (hit !== undefined) {
    texts.delete(key)
    texts.set(key, hit)
    return hit
  }
  const text = readEntry(entry).toString('utf8')
  texts.set(key, text)
  textBytes += text.length
  for (const [k, v] of texts) {
    if (textBytes <= TEXT_BUDGET) break
    texts.delete(k)
    textBytes -= v.length
  }
  return text
}

function extOf(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith('.edds.meta')) return '.edds.meta'
  const dot = lower.lastIndexOf('.')
  return dot >= 0 ? lower.slice(dot) : ''
}

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

// ---- resolving what a session asked for ---------------------------------------

type Resolved = { ok: true; sources: ArmaSource[] } | { ok: false; error: string }

/**
 * Sources matching a name: exact, then by substring, the way PakCLI took
 * "BaconZombies" for "BaconZombies_622120A5448725E3". An ambiguous name is an
 * error naming the candidates, not a silent pick of the first one.
 */
export function resolveSources(name?: string): Resolved {
  const all = armaSources()
  if (!all.length) {
    return {
      ok: false,
      error:
        'No Arma Reforger data found. Set the game folder or the mods folder in Deeproject under Settings → Arma Reforger.'
    }
  }
  const wanted = (name ?? '').trim().toLowerCase()
  if (!wanted || wanted === 'all' || wanted === '*') return { ok: true, sources: all }
  if (['vanilla', 'base', 'game', 'base game'].includes(wanted)) {
    const v = all.filter((s) => s.kind === 'vanilla')
    return v.length ? { ok: true, sources: v } : { ok: false, error: 'The base game was not found.' }
  }
  if (wanted === 'mods') return { ok: true, sources: all.filter((s) => s.kind === 'mod') }

  const exact = all.filter((s) => s.id.toLowerCase() === wanted)
  if (exact.length) return { ok: true, sources: exact }
  const partial = all.filter((s) => s.id.toLowerCase().includes(wanted))
  if (partial.length === 1) return { ok: true, sources: partial }
  if (partial.length > 1) {
    return {
      ok: false,
      error: `"${name}" matches ${partial.length} sources: ${partial.map((s) => s.id).join(', ')}. Be more specific.`
    }
  }
  return {
    ok: false,
    error: `No source called "${name}". Available: vanilla, ${all.filter((s) => s.kind === 'mod').map((s) => s.id).join(', ')}.`
  }
}

// ---- what a session can do ------------------------------------------------------

export interface ListResult {
  files: { source: string; path: string; bytes: number }[]
  total: number
  truncated: boolean
}

export function listFiles(sourceName: string | undefined, filter: string, limit = 500): ListResult | { error: string } {
  const r = resolveSources(sourceName)
  if (!r.ok) return { error: r.error }
  const needle = norm(filter)
  const files: ListResult['files'] = []
  let total = 0
  for (const s of r.sources) {
    for (const e of entriesOf(s)) {
      if (needle && !e.path.toLowerCase().includes(needle)) continue
      total++
      if (files.length < limit) files.push({ source: s.id, path: e.path, bytes: e.originalSize })
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files, total, truncated: total > files.length }
}

export interface ReadResult {
  source: string
  path: string
  text: string
  lines: number
  from: number
  to: number
  /** Other sources carrying the same path — the mods that override it, or the file it overrides. */
  alsoIn: string[]
}

/**
 * One file as text. With no source named, the base game is looked in first and
 * then each mod, and the answer says every source that has the same path —
 * which is how an override shows itself.
 */
export function readFile(
  sourceName: string | undefined,
  path: string,
  fromLine?: number,
  toLine?: number
): ReadResult | { error: string; suggestions?: string[] } {
  const r = resolveSources(sourceName)
  if (!r.ok) return { error: r.error }
  const wanted = norm(path)
  if (!wanted) return { error: 'No path given.' }

  const hits: { source: ArmaSource; entry: PakEntry }[] = []
  for (const s of r.sources) {
    const entries = entriesOf(s)
    const exact = entries.find((e) => e.path.toLowerCase() === wanted)
    const found = exact ?? entries.find((e) => e.path.toLowerCase().endsWith('/' + wanted))
    if (found) hits.push({ source: s, entry: found })
  }

  if (!hits.length) {
    const name = wanted.split('/').pop() ?? wanted
    const suggestions: string[] = []
    for (const s of r.sources) {
      for (const e of entriesOf(s)) {
        if (e.path.toLowerCase().includes(name)) suggestions.push(`${s.id}: ${e.path}`)
        if (suggestions.length >= 15) break
      }
      if (suggestions.length >= 15) break
    }
    return { error: `Not found: ${path}`, suggestions }
  }

  const { source, entry } = hits[0]
  const ext = extOf(entry.path)
  if (!TEXT_EXTS.has(ext)) {
    return {
      error: `${entry.path} is a binary file (${entry.originalSize} bytes). Use arma_extract to copy it into the project instead.`
    }
  }
  const all = textOf(entry).split('\n')
  const from = Math.max(1, Math.floor(fromLine ?? 1))
  // A whole script is usually what is wanted; the cap is for world layers,
  // which run to hundreds of thousands of lines.
  const to = Math.min(all.length, Math.floor(toLine ?? from + 1999))
  return {
    source: source.id,
    path: entry.path,
    text: all.slice(from - 1, to).join('\n'),
    lines: all.length,
    from,
    to,
    alsoIn: hits.slice(1).map((h) => h.source.id)
  }
}

export interface SearchHit {
  source: string
  path: string
  line: number
  text: string
  context?: string[]
}

export interface SearchOptions {
  source?: string
  /** Literal text, unless `regex` is set. Case-insensitive either way. */
  pattern: string
  regex?: boolean
  /** Extensions to search, e.g. [".c"]. Defaults to scripts, configs and prefabs. */
  exts?: string[]
  /** Only files whose path contains this. */
  pathFilter?: string
  context?: number
  maxResults?: number
}

export function search(
  opts: SearchOptions
): { hits: SearchHit[]; filesSearched: number; truncated: boolean; ms: number } | { error: string } {
  const r = resolveSources(opts.source)
  if (!r.ok) return { error: r.error }
  if (!opts.pattern) return { error: 'No pattern given.' }

  let re: RegExp
  try {
    re = opts.regex
      ? new RegExp(opts.pattern, 'i')
      : new RegExp(opts.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  } catch (err) {
    return { error: `Bad regular expression: ${err instanceof Error ? err.message : String(err)}` }
  }

  const all = opts.exts?.some((e) => e === '*')
  const exts = new Set((opts.exts?.length ? opts.exts : DEFAULT_SEARCH_EXTS).map((e) => (e.startsWith('.') ? e : '.' + e).toLowerCase()))
  const pathFilter = opts.pathFilter ? norm(opts.pathFilter) : ''
  const context = Math.min(10, Math.max(0, Math.floor(opts.context ?? 0)))
  const max = Math.min(1000, Math.max(1, Math.floor(opts.maxResults ?? 100)))

  const started = Date.now()
  const hits: SearchHit[] = []
  let filesSearched = 0
  let truncated = false

  outer: for (const s of r.sources) {
    for (const e of entriesOf(s)) {
      const ext = extOf(e.path)
      if (all ? !TEXT_EXTS.has(ext) : !exts.has(ext)) continue
      if (pathFilter && !e.path.toLowerCase().includes(pathFilter)) continue
      filesSearched++
      const text = textOf(e)
      // Most files do not match at all; checking the whole text first skips
      // splitting them into lines.
      if (!re.test(text)) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue
        if (hits.length >= max) {
          truncated = true
          break outer
        }
        const hit: SearchHit = { source: s.id, path: e.path, line: i + 1, text: lines[i].trim().slice(0, 400) }
        if (context) {
          hit.context = lines
            .slice(Math.max(0, i - context), Math.min(lines.length, i + context + 1))
            .map((l) => l.replace(/\r$/, ''))
        }
        hits.push(hit)
      }
    }
  }
  return { hits, filesSearched, truncated, ms: Date.now() - started }
}

export interface ClassHit {
  source: string
  path: string
  line: number
  /** "class" for the definition, "modded" for an override of it. */
  kind: 'class' | 'modded'
  declaration: string
}

/**
 * Where a script class is defined, and every `modded class` that changes it.
 *
 * The question a Reforger modder asks most, and the one a text search answers
 * worst: "class SCR_Foo" also matches SCR_FooComponent, comments and calls.
 * This looks only at declarations, across the base game and every mod, so the
 * answer says both what the class is and who has already modded it.
 */
export function findClass(name: string, sourceName?: string): { hits: ClassHit[]; ms: number } | { error: string } {
  const r = resolveSources(sourceName)
  if (!r.ok) return { error: r.error }
  const cls = name.trim()
  if (!/^\w+$/.test(cls)) return { error: 'A class name is letters, digits and underscores.' }
  const decl = new RegExp(`^\\s*(modded\\s+)?(?:sealed\\s+)?class\\s+${cls}\\b(?!\\s*;)`, 'm')
  const declLine = new RegExp(`^\\s*(modded\\s+)?(?:sealed\\s+)?class\\s+${cls}\\b(?!\\s*;)`)

  const started = Date.now()
  const hits: ClassHit[] = []
  for (const s of r.sources) {
    for (const e of entriesOf(s)) {
      if (extOf(e.path) !== '.c') continue
      const text = textOf(e)
      if (!decl.test(text)) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const m = declLine.exec(lines[i])
        if (!m) continue
        hits.push({
          source: s.id,
          path: e.path,
          line: i + 1,
          kind: m[1] ? 'modded' : 'class',
          declaration: lines[i].trim()
        })
      }
    }
  }
  // The definition first, then the overrides, base game ahead of mods.
  hits.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'class' ? -1 : 1))
  return { hits, ms: Date.now() - started }
}

/** Copy matching files out of the archives into a folder, keeping their paths. */
export function extract(
  sourceName: string | undefined,
  filter: string,
  outDir: string,
  limit = 2000
): { written: number; total: number; outDir: string; truncated: boolean } | { error: string } {
  const r = resolveSources(sourceName)
  if (!r.ok) return { error: r.error }
  if (r.sources.length > 1) {
    return { error: 'Name one source to extract from, so files with the same path cannot overwrite each other.' }
  }
  const needle = norm(filter)
  if (!needle) return { error: 'Give a filter; extracting a whole source is tens of gigabytes.' }
  const matches = entriesOf(r.sources[0]).filter((e) => e.path.toLowerCase().includes(needle))
  if (!matches.length) return { error: `Nothing in ${r.sources[0].id} matches "${filter}".` }

  let written = 0
  for (const e of matches.slice(0, limit)) {
    const target = join(outDir, ...e.path.split('/'))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, readEntry(e))
    written++
  }
  return { written, total: matches.length, outDir, truncated: matches.length > limit }
}
