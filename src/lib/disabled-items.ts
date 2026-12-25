import { z } from 'zod'

export const itemKinds = ['tools', 'prompts', 'resources', 'templates'] as const
export type ItemKind = (typeof itemKinds)[number]

/** Names or URIs turned off for AI apps, grouped by kind. */
export type DisabledItems = Partial<Record<ItemKind, string[]>>

/** Per-upstream disabled items configured on one connected app. */
export type AppDisabledItems = Record<string, DisabledItems>

const MAX_ITEMS_PER_KIND = 2000
const MAX_ITEM_LENGTH = 2048
const MAX_UPSTREAMS = 500

export const itemKindSchema = z.enum(itemKinds)
export const itemIdSchema = z.string().min(1).max(MAX_ITEM_LENGTH)
const itemListSchema = z.array(itemIdSchema).max(MAX_ITEMS_PER_KIND)

export const disabledItemsSchema: z.ZodType<DisabledItems> = z
  .strictObject({
    tools: itemListSchema.optional(),
    prompts: itemListSchema.optional(),
    resources: itemListSchema.optional(),
    templates: itemListSchema.optional(),
  })
  .transform(normalizeDisabledItems)

export const appDisabledItemsSchema: z.ZodType<AppDisabledItems> = z
  .record(z.string().min(1).max(200), disabledItemsSchema)
  .refine((value) => Object.keys(value).length <= MAX_UPSTREAMS)
  .transform(normalizeAppDisabledItems)

function cleanList(items: string[] | undefined): string[] | undefined {
  if (!items?.length) {
    return undefined
  }
  const unique = [...new Set(items.filter((item) => item.length > 0 && item.length <= MAX_ITEM_LENGTH))]
  unique.sort()
  return unique.length ? unique.slice(0, MAX_ITEMS_PER_KIND) : undefined
}

export function normalizeDisabledItems(items?: DisabledItems | null): DisabledItems {
  if (!items) {
    return {}
  }
  const result: DisabledItems = {}
  for (const kind of itemKinds) {
    const cleaned = cleanList(items[kind])
    if (cleaned) {
      result[kind] = cleaned
    }
  }
  return result
}

export function normalizeAppDisabledItems(map?: AppDisabledItems | null): AppDisabledItems {
  if (!map) {
    return {}
  }
  const result: AppDisabledItems = {}
  for (const [upstreamId, disabled] of Object.entries(map)) {
    const normalized = normalizeDisabledItems(disabled)
    if (countDisabledItems(normalized) > 0) {
      result[upstreamId] = normalized
    }
  }
  return result
}

function safeParse<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  let raw = value
  if (typeof value === 'string') {
    if (!value) {
      return undefined
    }
    try {
      raw = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  const parsed = schema.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

export function parseDisabledItems(value: unknown): DisabledItems {
  return safeParse(disabledItemsSchema, value) ?? {}
}

export function parseAppDisabledItems(value: unknown): AppDisabledItems | undefined {
  const parsed = safeParse(appDisabledItemsSchema, value)
  return parsed && Object.keys(parsed).length > 0 ? parsed : undefined
}

export function isItemDisabled(
  disabled: DisabledItems | undefined,
  kind: ItemKind,
  id: string,
): boolean {
  return Boolean(disabled?.[kind]?.includes(id))
}

export function setItemsDisabled(
  disabled: DisabledItems | undefined,
  kind: ItemKind,
  ids: string[],
  off: boolean,
): DisabledItems {
  const next = new Set(disabled?.[kind] ?? [])
  for (const id of ids) {
    if (off) {
      next.add(id)
    } else {
      next.delete(id)
    }
  }
  return normalizeDisabledItems({ ...disabled, [kind]: [...next] })
}

export function setAppItemsDisabled(
  map: AppDisabledItems | undefined,
  upstreamId: string,
  kind: ItemKind,
  ids: string[],
  off: boolean,
): AppDisabledItems {
  const updated = setItemsDisabled(map?.[upstreamId], kind, ids, off)
  const next: AppDisabledItems = { ...map }
  if (countDisabledItems(updated) > 0) {
    next[upstreamId] = updated
  } else {
    delete next[upstreamId]
  }
  return next
}

export function mergeDisabledItems(
  server: DisabledItems | undefined,
  app: DisabledItems | undefined,
): DisabledItems {
  if (!server && !app) {
    return {}
  }
  const merged: DisabledItems = {}
  for (const kind of itemKinds) {
    const list = cleanList([...(server?.[kind] ?? []), ...(app?.[kind] ?? [])])
    if (list) {
      merged[kind] = list
    }
  }
  return merged
}

export function countDisabledItems(disabled: DisabledItems | undefined): number {
  if (!disabled) {
    return 0
  }
  return (
    (disabled.tools?.length ?? 0) +
    (disabled.prompts?.length ?? 0) +
    (disabled.resources?.length ?? 0) +
    (disabled.templates?.length ?? 0)
  )
}

export function filterAppDisabledForSelection(
  map: AppDisabledItems | undefined,
  upstreamIds: string[],
): AppDisabledItems {
  if (!map) {
    return {}
  }
  const allowed = new Set(upstreamIds)
  const result: AppDisabledItems = {}
  for (const [id, disabled] of Object.entries(map)) {
    if (!allowed.has(id)) {
      continue
    }
    const normalized = normalizeDisabledItems(disabled)
    if (countDisabledItems(normalized) > 0) {
      result[id] = normalized
    }
  }
  return result
}
