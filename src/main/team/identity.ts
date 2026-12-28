import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import type { Project } from '@shared/types'

/** git@host:owner/repo.git and https://user@host/owner/repo are one place. */
export function normaliseRemote(url: string): string | null {
  const clean = url.trim().replace(/\/+$/, '').replace(/\.git$/i, '')
  const match =
    clean.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i) ?? clean.match(/^(?:[^@/]+@)?([^/:\\]{2,}):(.+)$/)
  return match ? `${match[1]}/${match[2].replace(/^\/+/, '')}`.toLowerCase() : null
}

function gitConfig(dotGit: string): string {
  if (statSync(dotGit).isDirectory()) return join(dotGit, 'config')
  // A worktree or submodule: .git is a file pointing at the real folder.
  const target = readFileSync(dotGit, 'utf8').replace(/^gitdir:\s*/, '').trim()
  const dir = isAbsolute(target) ? target : join(dirname(dotGit), target)
  const common = join(dir, 'commondir')
  return existsSync(common) ? join(dir, readFileSync(common, 'utf8').trim(), 'config') : join(dir, 'config')
}

function gitKey(path: string): string | null {
  try {
    for (let dir = path; ; dir = dirname(dir)) {
      const dotGit = join(dir, '.git')
      if (existsSync(dotGit)) {
        const config = readFileSync(gitConfig(dotGit), 'utf8')
        const remote =
          config.match(/\[remote "origin"\][^[]*?\n\s*url\s*=\s*(.+)/) ?? config.match(/\[remote "[^"]+"\][^[]*?\n\s*url\s*=\s*(.+)/)
        const where = remote ? normaliseRemote(remote[1]) : null
        const inside = relative(dir, path).replace(/\\/g, '/').toLowerCase()
        return where ? `git:${where}${inside ? `#${inside}` : ''}` : null
      }
      if (dirname(dir) === dir) return null
    }
  } catch {
    return null
  }
}

const cache = new Map<string, string | null>()

/** A remote can be added while the app is open; look again. */
export function forgetRemotes(): void {
  cache.clear()
}

export function projectKeys(project: Project): string[] {
  if (!cache.has(project.path)) cache.set(project.path, gitKey(project.path))
  const git = cache.get(project.path)
  const manual = project.team.key?.trim().toLowerCase()
  return [
    ...(manual ? [`key:${manual}`] : []),
    ...(git ? [git] : []),
    ...(project.roblox.universeId ? [`roblox:${project.roblox.universeId}`] : []),
    `name:${basename(project.path).toLowerCase()}`
  ]
}
