import { z } from 'zod'
import type { Json, JsonObject } from '@/server/types'

/** One question in the form built from a tool's input schema. Answers are kept as text. */
export type InputField = {
  name: string
  description?: string
  required: boolean
  kind: 'text' | 'number' | 'integer' | 'choice' | 'json'
  // For 'choice'. The answer is the chosen value written as JSON.
  choices?: Json[]
  // For 'text' with a known single-line format, e.g. "email" or "date".
  format?: string
  initial: string
}
export type InputProblem = 'required' | 'number' | 'integer' | 'json'

export function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: Json | undefined) {
  return typeof value === 'string' && value ? value : undefined
}

// Optional values are often written as "this type, or null". Leaving the field empty covers null.
function withoutNull(schema: JsonObject): JsonObject {
  if (Array.isArray(schema.type)) {
    const types = schema.type.filter((type) => type !== 'null')
    return types.length === 1 ? { ...schema, type: types[0] } : schema
  }
  const options = schema.anyOf ?? schema.oneOf
  if (Array.isArray(options)) {
    const rest = options.filter((option) => !isObject(option) || option.type !== 'null')
    const [only] = rest
    if (rest.length === 1 && isObject(only)) {
      const { anyOf: _any, oneOf: _one, ...outer } = schema
      return withoutNull({ ...only, ...outer })
    }
  }
  return schema
}

function kindOf(schema: JsonObject): Pick<InputField, 'kind' | 'choices'> {
  if ('const' in schema) {
    return { kind: 'choice', choices: [schema.const] }
  }
  if (Array.isArray(schema.enum)) {
    return { kind: 'choice', choices: schema.enum }
  }
  switch (schema.type) {
    case 'boolean':
      return { kind: 'choice', choices: [true, false] }
    case 'string':
      return { kind: 'text' }
    case 'number':
    case 'integer':
      return { kind: schema.type }
    default:
      return { kind: 'json' }
  }
}

export function inputFields(schema: JsonObject): InputField[] {
  if (!isObject(schema.properties)) {
    return []
  }
  const required = Array.isArray(schema.required) ? schema.required : []
  return Object.entries(schema.properties).map(([name, value]) => {
    const property = withoutNull(isObject(value) ? value : {})
    const { kind, choices } = kindOf(property)
    const preset = property.default ?? undefined
    return {
      name,
      description: text(property.description) ?? text(property.title),
      required: required.includes(name),
      kind,
      choices,
      format: text(property.format),
      initial:
        preset === undefined
          ? ''
          : kind === 'text' && typeof preset === 'string'
            ? preset
            : kind === 'json'
              ? JSON.stringify(preset, null, 2)
              : JSON.stringify(preset),
    }
  })
}

/** True when the schema asks for something the form can't show, so only JSON can answer it. */
export function needsJson(schema: JsonObject) {
  return (
    !isObject(schema.properties) &&
    ['$ref', 'anyOf', 'oneOf', 'allOf'].some((keyword) => keyword in schema)
  )
}

function readJson(source: string): Json {
  return z.json().parse(JSON.parse(source))
}

function readAnswer(field: InputField, answer: string): { value: Json } | { problem: InputProblem } {
  if (field.kind === 'text') {
    return { value: answer }
  }
  if (field.kind === 'number' || field.kind === 'integer') {
    const value = Number(answer)
    if (!Number.isFinite(value)) {
      return { problem: 'number' }
    }
    return field.kind === 'integer' && !Number.isInteger(value) ? { problem: 'integer' } : { value }
  }
  try {
    return { value: readJson(answer) }
  } catch {
    return { problem: 'json' }
  }
}

/** Turns the answers into a tool's arguments. Empty answers are left out. */
export function toArguments(fields: InputField[], answers: Record<string, string>) {
  const entries: [string, Json][] = []
  const problems: Record<string, InputProblem> = {}
  for (const field of fields) {
    const answer = answers[field.name] ?? ''
    if (field.kind === 'text' ? !answer : !answer.trim()) {
      if (field.required) {
        problems[field.name] = 'required'
      }
      continue
    }
    const result = readAnswer(field, answer)
    if ('problem' in result) {
      problems[field.name] = result.problem
    } else {
      entries.push([field.name, result.value])
    }
  }
  // fromEntries keeps a field called "__proto__" an ordinary one.
  return { args: Object.fromEntries(entries), problems }
}

/** Reads arguments typed as JSON. Null when the text isn't a JSON object. */
export function parseArguments(source: string): JsonObject | null {
  try {
    const value = source.trim() ? readJson(source) : {}
    return isObject(value) ? value : null
  } catch {
    return null
  }
}
