import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { inflateRawSync, inflateSync } from 'node:zlib'

/**
 * Enfusion `.pak` archives, as Arma Reforger ships its data and its mods.
 *
 * The layout is an IFF-style FORM of big-endian-sized chunks: HEAD, then DATA
 * (every file's bytes, back to back), then FILE — a directory tree whose leaves
 * point back into DATA. Only FILE is read to build an index; a file's bytes are
 * read from disk when someone asks for that file, so indexing a 2 GB archive
 * costs a few megabytes rather than two gigabytes.
 *
 * Ported from PakCLI, with the things that went quietly wrong there fixed:
 * names are decoded from their byte length rather than a character count,
 * offsets are unsigned, and a malformed directory is an error rather than an
 * index that simply stops early.
 */

export interface PakEntry {
  /** Path inside the archive, forward slashes, as the game references it. */
  path: string
  /** Archive this entry lives in. A source is usually several. */
  pak: string
  offset: number
  /** Bytes on disk. */
  size: number
  /** Bytes once inflated. */
  originalSize: number
  compressed: boolean
}

const ZLIB = 0x106

function tag(buf: Buffer, at: number): string {
  return buf.toString('latin1', at, at + 4)
}

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length)
  let done = 0
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, position + done)
    if (n === 0) throw new Error(`unexpected end of file at ${position + done}`)
    done += n
  }
  return buf
}

/** Index every file in one archive. Throws on anything that is not a pak. */
export function indexPak(file: string): PakEntry[] {
  const fd = openSync(file, 'r')
  try {
    const total = statSync(file).size
    const form = readAt(fd, 0, 12)
    if (tag(form, 0) !== 'FORM' || tag(form, 8) !== 'PAC1') {
      throw new Error('not an Enfusion pak (no FORM/PAC1 header)')
    }

    // Walk the chunks by their declared sizes rather than assuming an order or
    // a HEAD length, so a version that adds a chunk does not shift everything.
    let at = 12
    let files: Buffer | null = null
    while (at + 8 <= total) {
      const head = readAt(fd, at, 8)
      const name = tag(head, 0)
      const length = head.readUInt32BE(4)
      if (name === 'FILE') {
        files = readAt(fd, at + 8, length)
        break
      }
      at += 8 + length
    }
    if (!files) throw new Error('no FILE chunk')

    const out: PakEntry[] = []
    let p = 0
    const walk = (prefix: string): void => {
      const kind = files![p]
      const nameLength = files![p + 1]
      const name = files!.toString('utf8', p + 2, p + 2 + nameLength)
      p += 2 + nameLength
      const path = prefix ? `${prefix}/${name}` : name

      if (kind === 0) {
        const children = files!.readUInt32LE(p)
        p += 4
        for (let i = 0; i < children; i++) walk(path)
      } else if (kind === 1) {
        const offset = files!.readUInt32LE(p)
        const size = files!.readUInt32LE(p + 4)
        const originalSize = files!.readUInt32LE(p + 8)
        const compression = files!.readUInt32BE(p + 16)
        p += 24
        out.push({ path, pak: file, offset, size, originalSize, compressed: compression === ZLIB })
      } else {
        throw new Error(`unknown entry type ${kind} at byte ${p} of the file table`)
      }
    }
    // The root is a directory with an empty name.
    walk('')
    return out
  } finally {
    closeSync(fd)
  }
}

/** One file's bytes, inflated. */
export function readEntry(entry: PakEntry): Buffer {
  const fd = openSync(entry.pak, 'r')
  try {
    const raw = readAt(fd, entry.offset, entry.size)
    if (!entry.compressed) return raw
    try {
      return inflateSync(raw)
    } catch {
      // Some entries carry a bare deflate stream behind a header that is not a
      // valid zlib one; PakCLI skipped two bytes unconditionally for the same
      // reason.
      return inflateRawSync(raw.subarray(2))
    }
  } finally {
    closeSync(fd)
  }
}
