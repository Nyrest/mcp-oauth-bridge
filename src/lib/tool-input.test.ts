import { describe, expect, it } from 'vitest'
import { inputFields, needsJson, parseArguments, toArguments } from './tool-input'

const fields = inputFields({
  type: 'object',
  required: ['query', 'limit'],
  properties: {
    query: { type: 'string', description: 'What to find' },
    limit: { type: 'integer', default: 10 },
    ratio: { type: ['number', 'null'] },
    sort: { enum: ['new', 'old', 3] },
    exact: { type: 'boolean', default: false },
    since: { anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }], description: 'Start' },
    tags: { type: 'array', items: { type: 'string' }, default: ['a'] },
    any: true,
  },
})

describe('inputFields', () => {
  it('maps each property to a kind of field', () => {
    expect(fields.map(({ name, kind }) => [name, kind])).toEqual([
      ['query', 'text'],
      ['limit', 'integer'],
      ['ratio', 'number'],
      ['sort', 'choice'],
      ['exact', 'choice'],
      ['since', 'text'],
      ['tags', 'json'],
      ['any', 'json'],
    ])
    expect(fields[5]).toMatchObject({ format: 'date', description: 'Start', required: false })
  })

  it('fills in defaults, including false', () => {
    expect(fields.map((field) => field.initial)).toEqual([
      '',
      '10',
      '',
      '',
      'false',
      '',
      '[\n  "a"\n]',
      '',
    ])
  })

  it('handles schemas without properties', () => {
    expect(inputFields({ type: 'object' })).toEqual([])
    expect(needsJson({ type: 'object' })).toBe(false)
    expect(needsJson({ oneOf: [] })).toBe(true)
  })
})

describe('toArguments', () => {
  it('converts answers and leaves out empty ones', () => {
    const answers = { query: ' hi ', limit: '5', ratio: '', sort: '3', exact: 'true', tags: '["b"]' }
    expect(toArguments(fields, answers)).toEqual({
      args: { query: ' hi ', limit: 5, sort: 3, exact: true, tags: ['b'] },
      problems: {},
    })
  })

  it('reports what needs fixing', () => {
    expect(toArguments(fields, { limit: '1.5', ratio: 'x', tags: '[' }).problems).toEqual({
      query: 'required',
      limit: 'integer',
      ratio: 'number',
      tags: 'json',
    })
  })
})

it('accepts only JSON objects as arguments', () => {
  expect(parseArguments('')).toEqual({})
  expect(parseArguments('{"a":1}')).toEqual({ a: 1 })
  expect(parseArguments('[1]')).toBeNull()
  expect(parseArguments('{')).toBeNull()
})
