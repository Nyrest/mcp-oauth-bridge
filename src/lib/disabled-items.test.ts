import { expect, it } from 'vitest'
import {
  countDisabledItems,
  filterAppDisabledForSelection,
  isItemDisabled,
  mergeDisabledItems,
  normalizeAppDisabledItems,
  normalizeDisabledItems,
  parseAppDisabledItems,
  parseDisabledItems,
  setAppItemsDisabled,
  setItemsDisabled,
} from './disabled-items'

it('normalizes, deduplicates and drops empty disabled item lists', () => {
  expect(normalizeDisabledItems({ tools: ['b', 'a', 'a', ''], prompts: [] })).toEqual({
    tools: ['a', 'b'],
  })
  expect(normalizeDisabledItems({ tools: [] })).toEqual({})
  expect(parseDisabledItems('{"tools":["z","a"]}')).toEqual({ tools: ['a', 'z'] })
  expect(parseDisabledItems('not-json')).toEqual({})
})

it('toggles single and bulk items and cleans up empty maps', () => {
  let state = setItemsDisabled({}, 'tools', ['one', 'two'], true)
  expect(state).toEqual({ tools: ['one', 'two'] })
  expect(isItemDisabled(state, 'tools', 'one')).toBe(true)
  expect(countDisabledItems(state)).toBe(2)

  state = setItemsDisabled(state, 'tools', ['one'], false)
  expect(state).toEqual({ tools: ['two'] })
  state = setItemsDisabled(state, 'tools', ['two'], false)
  expect(state).toEqual({})

  let app = setAppItemsDisabled({}, 'aa', 'resources', ['file:///a'], true)
  expect(app).toEqual({ aa: { resources: ['file:///a'] } })
  app = setAppItemsDisabled(app, 'aa', 'resources', ['file:///a'], false)
  expect(app).toEqual({})
})

it('merges upstream and app disabled lists so app cannot re-enable upstream-off items', () => {
  const merged = mergeDisabledItems(
    { tools: ['server-off', 'both'], prompts: ['p-off'] },
    { tools: ['app-off', 'both'], resources: ['r-off'] },
  )
  expect(merged).toEqual({
    tools: ['app-off', 'both', 'server-off'],
    prompts: ['p-off'],
    resources: ['r-off'],
  })
})

it('filters and parses app disabled item maps safely', () => {
  const raw = JSON.stringify({ aa: { tools: ['x'] }, bb: { tools: [] }, cc: { prompts: ['y'] } })
  expect(parseAppDisabledItems(raw)).toEqual({
    aa: { tools: ['x'] },
    cc: { prompts: ['y'] },
  })
  expect(parseAppDisabledItems('{}')).toBeUndefined()
  expect(normalizeAppDisabledItems({ aa: {} })).toEqual({})
  expect(filterAppDisabledForSelection({ aa: { tools: ['x'] }, cc: { prompts: ['y'] } }, ['aa'])).toEqual({
    aa: { tools: ['x'] },
  })
})
