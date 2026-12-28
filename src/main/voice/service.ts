import { app, utilityProcess, type UtilityProcess } from 'electron'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { VoiceState } from '@shared/types'
import { MODEL_FILES, MODEL_URL } from './model'

/*
  Dictation, done on this machine. Handy's model is used where Handy is
  installed; otherwise the same files are downloaded once. The model takes over
  a gigabyte of memory, so it is let go after a while without use.
*/

const IDLE_MS = 10 * 60_000

type Reply = { ok: boolean; text: string; error?: string }

class Voice extends EventEmitter {
  private worker: UtilityProcess | null = null
  private waiting = new Map<number, (reply: Reply) => void>()
  private nextId = 1
  private idle: NodeJS.Timeout | null = null
  private download: AbortController | null = null
  private progress: number | null = null
  private error: string | null = null

  private handyDir(): string {
    return join(app.getPath('appData'), 'com.pais.handy', 'models', 'parakeet-tdt-0.6b-v3-int8')
  }

  private ownDir(): string {
    return join(app.getPath('userData'), 'voice-model')
  }

  private find(): { dir: string; model: 'handy' | 'downloaded' } | null {
    // Any size will do for Handy's copy: it may be a newer export.
    if (MODEL_FILES.every((f) => existsSync(join(this.handyDir(), f.name)))) return { dir: this.handyDir(), model: 'handy' }
    const own = MODEL_FILES.every((f) => {
      const path = join(this.ownDir(), f.name)
      return existsSync(path) && statSync(path).size === f.size
    })
    return own ? { dir: this.ownDir(), model: 'downloaded' } : null
  }

  state(): VoiceState {
    return { model: this.find()?.model ?? null, downloading: this.progress, error: this.error }
  }

  private publish(): void {
    this.emit('state', this.state())
  }

  async fetchModel(): Promise<VoiceState> {
    if (this.download || this.find()) return this.state()
    const abort = new AbortController()
    this.download = abort
    this.progress = 0
    this.error = null
    this.publish()
    const total = MODEL_FILES.reduce((sum, f) => sum + f.size, 0)
    let done = 0
    let shown = 0
    try {
      mkdirSync(this.ownDir(), { recursive: true })
      for (const file of MODEL_FILES) {
        const path = join(this.ownDir(), file.name)
        if (existsSync(path) && statSync(path).size === file.size) {
          done += file.size
          continue
        }
        const response = await fetch(MODEL_URL + file.name, { signal: abort.signal })
        if (!response.ok || !response.body) throw new Error(`The download answered ${response.status}.`)
        const hash = createHash('sha256')
        const count = new Transform({
          transform: (chunk: Buffer, _encoding, next) => {
            hash.update(chunk)
            done += chunk.length
            this.progress = Math.min(1, done / total)
            if (this.progress - shown >= 0.005) {
              shown = this.progress
              this.publish()
            }
            next(null, chunk)
          }
        })
        await pipeline(Readable.fromWeb(response.body as never), count, createWriteStream(`${path}.part`), { signal: abort.signal })
        if (hash.digest('hex') !== file.sha256) {
          rmSync(`${path}.part`)
          throw new Error(`${file.name} arrived damaged. Try again.`)
        }
        renameSync(`${path}.part`, path)
      }
    } catch (err) {
      if (!abort.signal.aborted) this.error = `The speech model could not be downloaded. ${err instanceof Error ? err.message : ''}`.trim()
    }
    this.download = null
    this.progress = null
    this.publish()
    return this.state()
  }

  cancelDownload(): void {
    this.download?.abort()
  }

  private engine(dir: string): UtilityProcess {
    if (this.worker) return this.worker
    const worker = utilityProcess.fork(join(__dirname, 'voiceWorker.js'), [], { serviceName: 'Deeproject dictation' })
    this.worker = worker
    worker.on('message', (reply: { id: number; text?: string; error?: string }) => {
      const wait = this.waiting.get(reply.id)
      this.waiting.delete(reply.id)
      wait?.(reply.error ? { ok: false, text: '', error: reply.error } : { ok: true, text: reply.text ?? '' })
    })
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = null
      for (const wait of this.waiting.values()) wait({ ok: false, text: '', error: 'The speech engine stopped.' })
      this.waiting.clear()
    })
    worker.postMessage({ dir, threads: Math.max(2, Math.min(8, Math.floor(cpus().length / 2))) })
    return worker
  }

  /** Called when recording starts, so loading overlaps with talking. */
  warm(): void {
    const found = this.find()
    if (found) this.engine(found.dir)
    this.rest()
  }

  private rest(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => {
      if (this.waiting.size === 0) this.worker?.kill()
    }, IDLE_MS)
  }

  transcribe(samples: Float32Array): Promise<Reply> {
    const found = this.find()
    if (!found) return Promise.resolve({ ok: false, text: '', error: 'The speech model is not here yet.' })
    this.rest()
    return new Promise((resolve) => {
      const id = this.nextId++
      this.waiting.set(id, resolve)
      this.engine(found.dir).postMessage({ id, samples })
    })
  }

  dispose(): void {
    if (this.idle) clearTimeout(this.idle)
    this.download?.abort()
    this.worker?.kill()
  }
}

export const voice = new Voice()
