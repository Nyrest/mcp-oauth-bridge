import { expect, it } from 'vitest'
import { slugError } from '@/server/mcp/naming'
import { freeSlug, readServers } from './server-import'

const plain = { headers: [], incomplete: false, off: false, token: undefined, problem: undefined }

it('reads the address, token and headers from each app format', () => {
  const headers = { Authorization: 'Bearer secret', 'X-Team': 'blue' }
  const url = 'https://a.test/mcp'
  const expected = [
    { ...plain, name: 'a', url, token: 'secret', headers: [{ name: 'X-Team', value: 'blue' }] },
  ]
  for (const file of [
    { mcpServers: { a: { url, headers } } },
    { servers: { a: { type: 'http', url, headers } }, inputs: [] },
    { mcp: { servers: { a: { url, headers } } } },
    { mcp: { a: { type: 'remote', url, headers, enabled: true } } },
    { context_servers: { a: { serverUrl: url, headers } } },
    { a: { httpUrl: url, headers } },
  ]) {
    expect(readServers(JSON.stringify(file))).toEqual(expected)
  }
})

it('accepts comments, trailing commas and a piece copied from the middle', () => {
  const source = `
    // my servers
    "a": { "url": "https://a.test/mcp//x", /* note */ "headers": {}, },
    "b": { "url": "https://b.test/,}" },`
  expect(readServers(source)?.map((entry) => entry.url)).toEqual([
    'https://a.test/mcp//x',
    'https://b.test/,}',
  ])
})

it('uses the address behind mcp-remote and fills in its env values', () => {
  const file = {
    mcpServers: {
      a: {
        command: 'npx',
        args: ['-y', 'mcp-remote@latest', 'https://a.test/sse', '--header', 'Authorization:${AUTH}'],
        env: { AUTH: 'Bearer secret' },
      },
    },
  }
  expect(readServers(JSON.stringify(file))).toEqual([
    { ...plain, name: 'a', url: 'https://a.test/sse', token: 'secret' },
  ])
})

it('marks what cannot be added and what is missing', () => {
  const file = {
    mcpServers: {
      local: { command: 'npx', args: ['-y', 'some-server'], env: { KEY: 'x' } },
      open: { url: 'http://192.168.1.2/mcp' },
      later: {
        url: 'https://a.test/mcp',
        headers: { Authorization: 'Bearer ${input:key}' },
        disabled: true,
      },
      basic: { url: 'https://b.test/mcp', headers: { Authorization: 'Basic abc' } },
      junk: 3,
    },
  }
  expect(readServers(JSON.stringify(file))).toEqual([
    { ...plain, name: 'local', url: '', problem: 'local' },
    { ...plain, name: 'open', url: 'http://192.168.1.2/mcp', problem: 'address' },
    { ...plain, name: 'later', url: 'https://a.test/mcp', incomplete: true, off: true },
    {
      ...plain,
      name: 'basic',
      url: 'https://b.test/mcp',
      headers: [{ name: 'Authorization', value: 'Basic abc' }],
    },
  ])
})

it('refuses text that has no servers', () => {
  for (const source of ['', 'hello', '[]', '{}', '{"mcpServers":{}}', '{"name":"x"}']) {
    expect(readServers(source)).toBeNull()
  }
})

it('gives every server a valid short name of its own', () => {
  const used = new Set(['github'])
  const names = ['GitHub', 'GitHub', 'settings', '天气', '天气', 'x', 'a'.repeat(40), 'a'.repeat(40)]
  const slugs = names.map((name) => freeSlug(name, used))
  expect(slugs.slice(0, 5)).toEqual(['github-2', 'github-3', 'server-settings', 'server', 'server-2'])
  expect(new Set(slugs).size).toBe(slugs.length)
  expect(slugs.map(slugError)).toEqual(slugs.map(() => null))
})
