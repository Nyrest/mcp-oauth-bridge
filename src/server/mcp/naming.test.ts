import { expect, it } from 'vitest'
import { parsePrefix, prefixName, prefixUri, slugError } from './naming'

it('round trips dashed slugs, delimiter-bearing names and URI templates', () => {
  const slug = 'work-2'
  const name = 'tools__find__all'
  const uri = 'git+ssh://host/{+path}?q=a+b'
  expect(parsePrefix(prefixName(slug, name), '__')).toEqual({ slug, original: name })
  expect(parsePrefix(prefixUri(slug, uri), '+')).toEqual({ slug, original: uri })
  expect(parsePrefix('unprefixed', '__')).toBeNull()
  expect(parsePrefix('work-2+', '+')).toBeNull()
  expect(parsePrefix('bad_slug__name', '__')).toBeNull()
})

it('validates slug boundaries and reserved names', () => {
  for (const slug of ['ab', 'a0', 'a--b', 'a'.repeat(32)]) {
    expect(slugError(slug)).toBeNull()
  }
  for (const slug of ['', 'a', '-abc', '0abc', 'ab-', 'Ab', 'a_b', 'a'.repeat(33)]) {
    expect(slugError(slug)).toBe('slug_invalid')
  }
  for (const slug of [
    'api',
    'auth',
    'oauth',
    'mcp',
    'settings',
    'apps',
    'setup',
    'sign-in',
    'well-known',
    'consent',
    'admin',
    'static',
    'assets',
  ]) {
    expect(slugError(slug)).toBe('slug_reserved')
  }
})
