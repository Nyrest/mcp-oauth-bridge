import { Link } from '@tanstack/react-router'
import { ArrowLeft, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useMobile } from '@/lib/theme'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'

export type Entry = {
  id: string
  name: string
  // True when `name` is the exact name apps use, not a title written for people.
  exact: boolean
  description?: string
  enabled?: boolean
  toggleLabel?: string
  onToggle?: (enabled: boolean) => void
  panel: () => ReactNode
}

export type EntryGroup = {
  label?: string
  entries: Entry[]
  onToggleAll?: (enabled: boolean) => void
  bulkPending?: boolean
}

function matches(entry: Entry, words: string[]) {
  const text = [entry.name, entry.id, entry.description].join(' ').toLowerCase()
  return words.every((word) => text.includes(word))
}

/** A searchable list beside the chosen item. On phones they take turns. */
export function ItemBrowser({
  groups,
  selected,
}: {
  groups: EntryGroup[]
  selected?: string
}) {
  const mobile = useMobile()
  const format = new Intl.NumberFormat(getLocale())
  const panel = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const all = groups.flatMap((group) => group.entries)
  const chosen = all.find((entry) => entry.id === selected)
  // Wide screens have room for both, so show the first item until one is chosen.
  const current = chosen ?? all[0]
  const shown = groups
    .map((group) => ({ ...group, entries: group.entries.filter((entry) => matches(entry, words)) }))
    .filter((group) => group.entries.length)

  const chosenId = chosen?.id
  useEffect(() => {
    if (chosenId !== undefined && matchMedia('(max-width: 767px)').matches) {
      panel.current?.scrollIntoView({ block: 'start' })
    }
  }, [chosenId])

  return (
    <div
      ref={panel}
      className="panel grid min-w-0 scroll-mt-20 items-start md:grid-cols-[minmax(240px,1fr)_2fr]"
    >
      <div
        className={
          'min-w-0 md:sticky md:top-16 md:max-h-[calc(100dvh-4rem)] md:overflow-y-auto ' +
          (chosen ? 'max-md:hidden' : '')
        }
      >
        {all.length > 6 && (
          <div className="sticky top-0 z-10 border-b-2 border-frame bg-surface">
            <Search
              className="pointer-events-none absolute start-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              type="search"
              className="border-0! ps-10"
              value={query}
              aria-label={m.explore_search()}
              placeholder={m.explore_search()}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        )}
        {shown.map(({ label, entries, onToggleAll, bulkPending }, index) => {
          const original = groups.find((group) => group.label === label)?.entries ?? entries
          const enabledCount = original.filter((entry) => entry.enabled !== false).length
          const hasAllOff = enabledCount === 0
          const hasAllOn = enabledCount === original.length
          return (
            <section key={label ?? index}>
              {(label || onToggleAll) && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {label && <h2 className="mono-label text-muted-foreground">{label}</h2>}
                    {onToggleAll && (
                      <span className="mono-label text-muted-foreground">
                        {m.items_enabled_count({
                          enabled: format.format(enabledCount),
                          total: format.format(original.length),
                        })}
                      </span>
                    )}
                  </div>
                  {onToggleAll && (
                    <div className="flex flex-wrap items-center gap-1">
                      {!hasAllOn && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={bulkPending}
                          onClick={() => onToggleAll(true)}
                        >
                          {m.items_enable_all()}
                        </Button>
                      )}
                      {!hasAllOff && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={bulkPending}
                          onClick={() => onToggleAll(false)}
                        >
                          {m.items_disable_all()}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <ul>
                {entries.map((entry) => {
                  const off = entry.enabled === false
                  return (
                    <li key={entry.id} className="flex items-center border-b">
                      <Link
                        to="."
                        search={(previous) => ({ ...previous, item: entry.id })}
                        replace={!mobile}
                        resetScroll={false}
                        preload={false}
                        aria-current={entry === current ? 'true' : undefined}
                        className="item-link min-w-0 flex-1"
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <span
                            className={
                              'min-w-0 [overflow-wrap:anywhere] ' +
                              (entry.exact
                                ? 'font-mono text-[13px] font-semibold '
                                : 'font-semibold ') +
                              (off ? 'opacity-60' : '')
                            }
                          >
                            {entry.name}
                          </span>
                          {off && (
                            <span className="mono-label chip" data-status="off">
                              {m.servers_off()}
                            </span>
                          )}
                        </span>
                        {entry.description && (
                          <span
                            className={
                              'hint mt-1 line-clamp-2 [overflow-wrap:anywhere] ' +
                              (off ? 'opacity-60' : '')
                            }
                          >
                            {entry.description}
                          </span>
                        )}
                      </Link>
                      {entry.onToggle && (
                        <div className="flex shrink-0 items-center pe-3 ps-1">
                          <Switch
                            checked={!off}
                            aria-label={entry.toggleLabel ?? m.items_toggle_label({ name: entry.name })}
                            onCheckedChange={(checked) => entry.onToggle?.(checked)}
                          />
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
        {!shown.length && <p className="hint p-5">{m.explore_no_match()}</p>}
      </div>
      {current && (
        <div
          className={
            'min-w-0 self-stretch border-frame md:border-s-2 ' + (chosen ? '' : 'max-md:hidden')
          }
        >
          <Link
            to="."
            search={(previous) => ({ ...previous, item: undefined })}
            resetScroll={false}
            preload={false}
            className="under flex min-h-12 items-center gap-2 border-b-2 border-frame px-5 text-sm font-semibold md:hidden"
          >
            <ArrowLeft className="size-4" aria-hidden />
            {m.explore_back()}
          </Link>
          <div key={current.id}>{current.panel()}</div>
        </div>
      )}
    </div>
  )
}
