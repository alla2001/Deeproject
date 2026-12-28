import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** One value in the app's data folder, encrypted with the Windows account key. */
export class SecretFile<T> {
  private cache: T | null = null
  private loaded = false

  constructor(private readonly name: string) {}

  private path(): string {
    return join(app.getPath('userData'), this.name)
  }

  get(): T | null {
    if (this.loaded) return this.cache
    this.loaded = true
    try {
      if (!existsSync(this.path())) return null
      const raw = readFileSync(this.path())
      const text = raw.toString('utf8')
      this.cache = JSON.parse(
        text.startsWith('plain:') ? text.slice(6) : safeStorage.decryptString(raw)
      ) as T
    } catch (err) {
      console.error(`[secrets] could not read ${this.name}`, err)
    }
    return this.cache
  }

  set(value: T | null): void {
    this.cache = value
    this.loaded = true
    if (value === null) {
      if (existsSync(this.path())) unlinkSync(this.path())
      return
    }
    const text = JSON.stringify(value)
    writeFileSync(
      this.path(),
      safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : `plain:${text}`
    )
  }
}
