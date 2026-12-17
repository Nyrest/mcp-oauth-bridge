import { beforeEach, expect, it, vi } from 'vitest'
import { decrypt, deriveKeyBytes, encrypt, getAppSecret } from './crypto'

const bindings = vi.hoisted(() => ({ APP_SECRET: '' }))
vi.mock('cloudflare:workers', () => ({ env: bindings }))

beforeEach(() => {
  bindings.APP_SECRET = 'a'.repeat(32)
})

it('round-trips UTF-8 values and uses independent 12-byte IVs', async () => {
  const value = 'example 🔑'
  const first = await encrypt(value)
  const second = await encrypt(value)
  expect(first).toMatch(/^v1\.[\w-]{16}\.[\w-]+$/)
  expect(first.split('.')[1]).not.toBe(second.split('.')[1])
  expect(await decrypt(first)).toBe(value)
  expect(await decrypt(await encrypt(''))).toBe('')
})

it('returns null after key rotation or invalid ciphertext', async () => {
  const encrypted = await encrypt('token')
  expect(await decrypt(encrypted + '.')).toBeNull()
  expect(await decrypt(encrypted.replace('v1.', 'v2.'))).toBeNull()
  expect(await decrypt('v1.0000000000000000.!!!')).toBeNull()
  bindings.APP_SECRET = 'b'.repeat(32)
  expect(await decrypt(encrypted)).toBeNull()
})

it('derives stable independent 256-bit keys per purpose', async () => {
  const auth = await deriveKeyBytes('auth')
  expect(auth).toHaveLength(32)
  expect(await deriveKeyBytes('auth')).toEqual(auth)
  expect(await deriveKeyBytes('upstream-tokens')).not.toEqual(auth)
})

it('rejects missing or short secrets', () => {
  expect(getAppSecret()).toHaveLength(32)
  bindings.APP_SECRET = 'a'.repeat(31)
  expect(getAppSecret()).toBeNull()
  bindings.APP_SECRET = ''
  expect(getAppSecret()).toBeNull()
})
