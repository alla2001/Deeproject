import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'

/*
  Everything a team shares is sealed before it leaves this machine. The invite
  code carries one random secret; the team's id, the password the relay checks
  and the encryption key are all derived from it, so the relay can tell members
  from strangers without ever being able to read what they send.
*/

const PREFIX = 'dpteam1.'

export interface TeamKeys {
  url: string
  invite: string
  team: string
  auth: string
  key: Buffer
}

function derive(secret: Buffer, info: string, bytes: number): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'deeproject-team', info, bytes))
}

/** Accepts what people paste: no scheme, a trailing slash, stray spaces. */
export function normaliseRelayUrl(input: string): string {
  const raw = input.trim().replace(/\/+$/, '')
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !local) throw new Error('The relay address has to be https.')
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export function makeInvite(url: string): string {
  const payload = JSON.stringify({ u: normaliseRelayUrl(url), s: randomBytes(32).toString('base64url') })
  return PREFIX + Buffer.from(payload).toString('base64url')
}

export function openInvite(invite: string): TeamKeys {
  const clean = invite.replace(/\s+/g, '')
  try {
    if (!clean.startsWith(PREFIX)) throw new Error()
    const { u, s } = JSON.parse(Buffer.from(clean.slice(PREFIX.length), 'base64url').toString('utf8'))
    const secret = Buffer.from(s, 'base64url')
    if (secret.length !== 32) throw new Error()
    return {
      url: normaliseRelayUrl(u),
      invite: clean,
      team: derive(secret, 'id', 16).toString('hex'),
      auth: derive(secret, 'auth', 32).toString('hex'),
      key: derive(secret, 'encrypt', 32)
    }
  } catch {
    throw new Error('That is not a Deeproject invite code.')
  }
}

/** `context` is checked on opening, so a blob cannot be passed off as another kind. */
export function seal(key: Buffer, context: string, data: Buffer): Buffer {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(context))
  const body = Buffer.concat([cipher.update(data), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), body])
}

export function open(key: Buffer, context: string, blob: Buffer): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12))
  decipher.setAAD(Buffer.from(context))
  decipher.setAuthTag(blob.subarray(12, 28))
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()])
}

export function docId(key: Buffer, member: string, sessionId: string): string {
  return createHmac('sha256', key).update(`${member}:${sessionId}`).digest('hex').slice(0, 32)
}
