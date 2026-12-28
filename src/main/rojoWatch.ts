import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Project, RojoPresence } from '@shared/types'
import { findProjectFiles, rojoManager } from './rojo'

/*
  Which Rojo servers are running on this machine, and which have Studio attached.

  Deeproject knows about the servers it starts, but not about one Claude started
  by typing `rojo serve`, and Rojo itself does not say who is connected. Windows
  does: its TCP table lists every listening port with the process that owns it,
  and every open connection. Studio holds one open for as long as it is syncing.
*/

interface Server {
  pid: number
  port: number
  studio: boolean
}

interface Known {
  command: string
  name: string | null
}

const LISTEN = 2
const ESTABLISHED = 5
const POLL_MS = 3000

type TcpRow = { state: number; localPort: number; remotePort: number; pid: number }

let native: { table: () => TcpRow[]; image: (pid: number) => string } | null | undefined

function win32(): typeof native {
  if (native !== undefined) return native
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as typeof import('koffi')
    const ip = koffi.load('iphlpapi.dll')
    const kernel = koffi.load('kernel32.dll')
    const getTable = ip.func(
      'uint32 __stdcall GetExtendedTcpTable(void *table, _Inout_ uint32 *size, bool order, uint32 af, int cls, uint32 reserved)'
    )
    const openProcess = kernel.func('void* __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)')
    const closeHandle = kernel.func('bool __stdcall CloseHandle(void *h)')
    const imageName = kernel.func(
      'bool __stdcall QueryFullProcessImageNameW(void *h, uint32 flags, void *name, _Inout_ uint32 *size)'
    )
    const swap = (v: number): number => ((v & 0xff) << 8) | ((v >> 8) & 0xff)
    native = {
      table() {
        // The table can grow between asking its size and reading it.
        let buffer = Buffer.alloc(64 * 1024)
        for (let attempt = 0; attempt < 4; attempt++) {
          const size = [buffer.length]
          const status = getTable(buffer, size, false, 2, 5, 0)
          if (status === 122) {
            buffer = Buffer.alloc(size[0] + 8192)
            continue
          }
          if (status !== 0) return []
          const rows: TcpRow[] = []
          for (let i = 0, at = 4, n = buffer.readUInt32LE(0); i < n; i++, at += 24) {
            rows.push({
              state: buffer.readUInt32LE(at),
              localPort: swap(buffer.readUInt32LE(at + 8)),
              remotePort: swap(buffer.readUInt32LE(at + 16)),
              pid: buffer.readUInt32LE(at + 20)
            })
          }
          return rows
        }
        return []
      },
      image(pid) {
        const handle = openProcess(0x1000, false, pid)
        if (!handle) return ''
        try {
          const name = Buffer.alloc(2048)
          const size = [1024]
          return imageName(handle, 0, name, size) ? name.toString('utf16le', 0, size[0] * 2) : ''
        } finally {
          closeHandle(handle)
        }
      }
    }
  } catch (err) {
    console.error('[rojo-watch] unavailable', err)
    native = null
  }
  return native
}

const fileName = (path: string): string => path.split('\\').pop()!.toLowerCase()

export function listRojoServers(): Server[] {
  const api = win32()
  if (!api) return []
  const rows = api.table()
  const images = new Map<number, string>()
  const image = (pid: number): string => {
    if (!images.has(pid)) images.set(pid, fileName(api.image(pid)))
    return images.get(pid)!
  }
  return rows
    .filter((r) => r.state === LISTEN && r.pid > 4 && image(r.pid) === 'rojo.exe')
    .map((r) => ({
      pid: r.pid,
      port: r.localPort,
      studio: rows.some(
        (c) => c.state === ESTABLISHED && c.remotePort === r.localPort && image(c.pid).startsWith('robloxstudio')
      )
    }))
}

function commandLine(pid: number): Promise<string> {
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve) => {
    execFile(
      powershell,
      ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`],
      { windowsHide: true, timeout: 15_000 },
      (err, stdout) => resolve(err ? '' : stdout.trim())
    )
  })
}

/**
 * The project name a server reports. Older versions answer in JSON and newer
 * ones in MessagePack; in both the name follows its key.
 */
export function readProjectName(body: Buffer): string | null {
  try {
    return (JSON.parse(body.toString('utf8')) as { projectName?: string }).projectName ?? null
  } catch {
    // Not JSON.
  }
  const at = body.indexOf('projectName')
  if (at < 0) return null
  let i = at + 'projectName'.length
  const tag = body[i++]
  let length = -1
  if (tag >= 0xa0 && tag <= 0xbf) length = tag & 0x1f
  else if (tag === 0xd9) length = body[i++]
  else if (tag === 0xda) {
    length = body.readUInt16BE(i)
    i += 2
  }
  return length >= 0 ? body.toString('utf8', i, i + length) : null
}

async function serverName(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/rojo`, { signal: AbortSignal.timeout(3000) })
    return readProjectName(Buffer.from(await response.arrayBuffer()))
  } catch {
    return null
  }
}

/** The folder as saved, and where it really is if that goes through a link. */
function foldersOf(project: Project): string[] {
  const paths = [project.path]
  try {
    paths.push(realpathSync.native(project.path))
  } catch {
    // The folder is missing; the saved path is all there is.
  }
  return paths.map((p) => `${p.toLowerCase().replace(/\\+$/, '')}\\`)
}

function declaredNames(project: Project): string[] {
  const names: string[] = []
  for (const file of findProjectFiles(project.path)) {
    try {
      const name = (JSON.parse(readFileSync(join(project.path, file), 'utf8')) as { name?: string }).name
      if (name) names.push(name)
    } catch {
      // Not readable as JSON; Rojo will have said so itself.
    }
  }
  return names
}

class RojoWatch extends EventEmitter {
  private timer: NodeJS.Timeout | null = null
  private known = new Map<number, Known>()
  private current = new Map<string, RojoPresence & { pid: number }>()
  private projects: () => Project[] = () => []
  private scanning = false

  /** Runs only while somebody is interested: the table has no change event. */
  start(projects: () => Project[]): void {
    this.projects = projects
    if (this.timer) return
    this.timer = setInterval(() => void this.scan(), POLL_MS)
    void this.scan()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.current.clear()
  }

  get(projectId: string): RojoPresence | null {
    const found = this.current.get(projectId)
    return found ? { port: found.port, studioConnected: found.studioConnected, external: found.external } : null
  }

  async scan(): Promise<void> {
    if (this.scanning) return
    this.scanning = true
    try {
      const servers = listRojoServers()
      for (const pid of this.known.keys()) if (!servers.some((s) => s.pid === pid)) this.known.delete(pid)
      const next = new Map<string, RojoPresence & { pid: number }>()
      for (const server of servers) {
        const owner = await this.ownerOf(server)
        if (!owner) continue
        const before = next.get(owner.id)
        // Two servers for one project: the one Studio is using is the answer.
        if (before?.studioConnected) continue
        next.set(owner.id, { pid: server.pid, port: server.port, studioConnected: server.studio, external: owner.external })
      }
      const changed = JSON.stringify([...next]) !== JSON.stringify([...this.current])
      this.current = next
      if (changed) this.emit('change')
    } finally {
      this.scanning = false
    }
  }

  private async ownerOf(server: Server): Promise<{ id: string; external: boolean } | null> {
    const managed = rojoManager.allStates().find((s) => s.port === server.port && (s.status === 'running' || s.status === 'starting'))
    if (managed) return { id: managed.projectId, external: false }
    let known = this.known.get(server.pid)
    if (!known) {
      const [command, name] = await Promise.all([commandLine(server.pid), serverName(server.port)])
      known = { command: command.toLowerCase().replace(/\//g, '\\'), name }
      this.known.set(server.pid, known)
    }
    const projects = this.projects()
    // Longest first, so a project inside another's folder is not mistaken for it.
    const byPath = [...projects]
      .sort((a, b) => b.path.length - a.path.length)
      .find((p) => foldersOf(p).some((folder) => known.command.includes(folder)))
    if (byPath) return { id: byPath.id, external: true }
    const byName = known.name ? projects.filter((p) => declaredNames(p).includes(known.name!)) : []
    if (byName.length === 1) return { id: byName[0].id, external: true }
    const byPort = (byName.length ? byName : projects).filter((p) => p.rojo.port === server.port)
    return byPort.length === 1 ? { id: byPort[0].id, external: true } : null
  }

  /** End whichever server is serving this project, however it was started. */
  async disconnect(projectId: string): Promise<{ ok: boolean; error?: string }> {
    await this.scan()
    const found = this.current.get(projectId)
    if (!found) {
      rojoManager.stop(projectId)
      return { ok: true }
    }
    if (!found.external) rojoManager.stop(projectId)
    else if (listRojoServers().some((s) => s.pid === found.pid && s.port === found.port)) {
      await new Promise<void>((resolve) => {
        execFile('taskkill', ['/pid', String(found.pid), '/T', '/F'], { windowsHide: true }, () => resolve())
      })
    }
    // Say it worked only once the port has really been let go of.
    for (let i = 0; i < 20; i++) {
      if (!listRojoServers().some((s) => s.port === found.port)) {
        await this.scan()
        return { ok: true }
      }
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    return { ok: false, error: `Rojo on port ${found.port} did not stop.` }
  }
}

export const rojoWatch = new RojoWatch()
