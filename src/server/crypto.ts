import { env } from 'cloudflare:workers'

export function getAppSecret(): string | null {
  const secret = env.APP_SECRET
  return typeof secret === 'string' && secret.length >= 32 ? secret : null
}

const encoder = new TextEncoder()

type EncryptionLabel = 'upstream-tokens' | 'call-details'

export async function deriveKeyBytes(label: 'auth' | EncryptionLabel) {
  const secret = getAppSecret()
  if (!secret) {
    throw new Error('APP_SECRET is missing or too short')
  }
  const root = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveBits',
  ])
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      info: encoder.encode(label),
    },
    root,
    256,
  )
  return new Uint8Array(bits)
}

export function randomState() {
  return encode(crypto.getRandomValues(new Uint8Array(32)))
}

function encode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function decode(value: string) {
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  if (encode(bytes) !== value) {
    throw new Error('Invalid base64url')
  }
  return bytes
}

export async function getAuthSecret() {
  return encode(await deriveKeyBytes('auth'))
}

async function encryptionKey(label: EncryptionLabel) {
  return crypto.subtle.importKey('raw', await deriveKeyBytes(label), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
}

export async function encrypt(
  plain: string,
  label: EncryptionLabel = 'upstream-tokens',
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await encryptionKey(label),
    encoder.encode(plain),
  )
  return `v1.${encode(iv)}.${encode(new Uint8Array(ciphertext))}`
}

export async function decrypt(
  s: string,
  label: EncryptionLabel = 'upstream-tokens',
): Promise<string | null> {
  const [version, nonce, payload, extra] = s.split('.')
  if (version !== 'v1' || nonce?.length !== 16 || !payload || extra !== undefined) {
    return null
  }
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: decode(nonce) },
      await encryptionKey(label),
      decode(payload),
    )
    return new TextDecoder().decode(plain)
  } catch {
    return null
  }
}
