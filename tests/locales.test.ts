import { readdir, readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { locales } from '@/paraglide/runtime.js'

const variant = z.object({
  declarations: z.array(z.string()),
  match: z.record(z.string(), z.string()),
})
const catalog = z.record(z.string(), z.union([z.string(), z.array(variant).min(1)]))

function placeholders(text: string) {
  const names = [...text.matchAll(/\{\s*(\w+)\s*(?=[:}])/g)].map((match) => match[1])
  return [...new Set(names)].sort()
}

// Plural categories differ by language. Compare inputs and distinct placeholder
// sets across all branches without requiring the same number of branches.
function contract(message: string | z.infer<typeof variant>[]) {
  if (typeof message === 'string') {
    return placeholders(message)
  }
  return message.map(({ declarations, match }) => ({
    inputs: declarations.filter((value) => value.startsWith('input ')).sort(),
    branches: new Set(Object.values(match).map((text) => placeholders(text).join(','))),
  }))
}

async function readCatalog(locale: string) {
  const json = await readFile(`messages/${locale}.json`, 'utf-8')
  return catalog.parse(JSON.parse(json))
}

it('has one message file per configured locale', async () => {
  const files = (await readdir('messages')).filter((name) => name.endsWith('.json'))
  expect(files.sort()).toEqual(locales.map((locale) => `${locale}.json`).sort())
})

it.each(locales.filter((locale) => locale !== 'en'))(
  '%s matches the English message contracts',
  async (locale) => {
    const [english, translated] = await Promise.all([readCatalog('en'), readCatalog(locale)])
    expect(Object.keys(translated).sort()).toEqual(Object.keys(english).sort())
    for (const [key, source] of Object.entries(english)) {
      expect(contract(translated[key]), key).toEqual(contract(source))
    }
  },
)
