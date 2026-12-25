import { Link } from '@tanstack/react-router'
import { ArrowLeft, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { useMobile } from '@/lib/theme'
import * as m from '@/paraglide/messages.js'

export type Entry = {
  id: string
  name: string
  // True when `name` is the exact name apps use, not a title written for people.
  exact: boolean
  description?: string
  panel: () => ReactNode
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
  groups: { label?: string; entries: Entry[] }[]
  selected?: string
}) {
  const mobile = useMobile()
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
        {shown.map(({ label, entries }) => (
          <section key={label ?? ''}>
            {label && (
              <h2 className="mono-label border-b px-4 pt-5 pb-2 text-muted-foreground">{label}</h2>
            )}
            <ul>
              {entries.map((entry) => (
                <li key={entry.id} className="border-b">
                  <Link
                    to="."
                    search={(previous) => ({ ...previous, item: entry.id })}
                    replace={!mobile}
                    resetScroll={false}
                    preload={false}
                    aria-current={entry === current ? 'true' : undefined}
                    className="item-link"
                  >
                    <span
                      className={
                        'block [overflow-wrap:anywhere] ' +
                        (entry.exact ? 'font-mono text-[13px] font-semibold' : 'font-semibold')
                      }
                    >
                      {entry.name}
                    </span>
                    {entry.description && (
                      <span className="hint mt-1 line-clamp-2 [overflow-wrap:anywhere]">
                        {entry.description}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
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
