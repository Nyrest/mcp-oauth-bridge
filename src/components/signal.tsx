import { Check, ChevronDown, Copy, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import type { UpstreamView } from '@/server/types'
import { Mark } from './brand'

export function useCopy(kind: 'link' | 'text' = 'link') {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      clearTimeout(timer.current)
      setCopied(true)
      timer.current = setTimeout(() => setCopied(false), 1500)
      if (matchMedia('(max-width: 767px)').matches) {
        toast.success(kind === 'link' ? m.servers_copied() : m.common_copied())
      }
    } catch {
      toast.error(kind === 'link' ? m.errors_copy() : m.errors_copy_text())
    }
  }
  return { copied, copy }
}

export function ConnectionTicket({ origin }: { origin: string }) {
  const link = origin + '/mcp'
  const { copied, copy } = useCopy()
  const label = copied ? m.common_copied() : m.servers_copy()
  return (
    <div className="ticket-strip">
      <span className="min-w-0 flex-1 self-center py-2 pe-1 font-mono text-lg leading-tight [overflow-wrap:anywhere] select-all max-sm:text-[15px] max-sm:break-all md:pe-2">
        {origin}
        <wbr />
        /mcp
      </span>
      <button
        type="button"
        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 border-s-2 border-dashed border-on-signal px-2 text-sm font-semibold"
        onClick={() => void copy(link)}
        aria-label={label}
      >
        {copied ? <Check className="size-5" /> : <Copy className="size-5" />}
        <span aria-live="polite" className="hidden md:inline">
          {label}
        </span>
      </button>
    </div>
  )
}

export function statusOf(server: UpstreamView) {
  if (!server.enabled) {
    return 'off'
  }
  if (server.tokenUnreadable) {
    return 'token'
  }
  if (server.signIn && server.signIn.state !== 'connected') {
    return 'signin'
  }
  return server.status
}
const statusLabels = {
  ok: m.servers_live,
  error: m.servers_fault,
  unknown: m.servers_unchecked,
  off: m.servers_off,
  token: m.servers_needs_token,
  signin: m.servers_needs_sign_in,
}
export function StatusChip({ server }: { server: UpstreamView }) {
  const status = statusOf(server)
  return (
    <span className="mono-label chip" data-status={status}>
      {statusLabels[status]()}
    </span>
  )
}

function summary(servers: UpstreamView[]) {
  const totals = { ok: 0, off: 0, unknown: 0, error: 0, token: 0, signin: 0 }
  for (const server of servers) {
    totals[statusOf(server)]++
  }
  return [
    { status: 'ok', count: totals.ok, label: m.servers_live_count },
    { status: 'off', count: totals.off, label: m.servers_off_count },
    {
      status: 'token',
      count: totals.token + totals.signin + totals.error,
      label: m.servers_attention_count,
    },
    { status: 'unknown', count: totals.unknown, label: m.servers_unchecked_count },
  ].flatMap(({ status, count, label }) => (count ? [{ status, text: label({ count }) }] : []))
}

const strokes = {
  ok: { color: 'var(--signal)', dash: '8 6', width: 3 },
  off: { color: 'var(--off)', dash: '1.5 5', width: 1.5 },
  error: { color: 'var(--fault)', dash: '7 5', width: 2 },
  unknown: { color: 'var(--muted-ink)', dash: undefined, width: 1.5 },
  token: { color: 'var(--warn)', dash: '7 5', width: 2 },
  signin: { color: 'var(--warn)', dash: '7 5', width: 2 },
}
function SignalMap({ servers, description }: { servers: UpstreamView[]; description: string }) {
  const nodes = servers.slice(0, 6)
  return (
    <svg
      className="mx-auto hidden w-full max-w-[560px] lg:block"
      viewBox="0 0 560 264"
      role="img"
      aria-label={m.servers_map({ summary: description })}
    >
      <path d="M80 132 H200" stroke="var(--ink)" strokeWidth="3" />
      <rect
        x="24"
        y="104"
        width="56"
        height="56"
        fill="var(--on-signal)"
        className="dark:stroke-frame"
        strokeWidth="2"
      />
      <Sparkles x={42} y={122} size={20} color="var(--signal)" />
      <text x="52" y="181" className="mono-label large" textAnchor="middle" fill="var(--ink)">
        {m.servers_ai_apps()}
      </text>
      {nodes.map((server, index) => {
        const more = index === 5 && servers.length > 6
        const status = more ? 'unknown' : statusOf(server)
        const { color, dash, width } = strokes[status]
        const y =
          132 + (index - (nodes.length - 1) / 2) * Math.min(50, 216 / Math.max(1, nodes.length - 1))
        const name = more ? m.servers_more({ count: servers.length - 5 }) : server.name
        return (
          <g key={server.id} data-cable={status}>
            <path
              className={status === 'ok' ? 'flow' : ''}
              d={`M248 132 C314 132 314 ${y} 380 ${y}`}
              fill="none"
              stroke={color}
              strokeWidth={width}
              strokeDasharray={dash}
              strokeLinecap={status === 'off' ? 'round' : undefined}
            />
            {status === 'error' && (
              <path
                transform={`translate(314 ${(132 + y) / 2})`}
                d="M-5 -5L5 5M5 -5L-5 5"
                stroke={color}
                strokeWidth="3"
              />
            )}
            <rect
              x="380"
              y={y - 7}
              width="14"
              height="14"
              fill={color}
              stroke="var(--ink)"
              strokeWidth="1.5"
            />
            <foreignObject x={405} y={y - 12} width="152" height="24">
              <div className="truncate font-mono text-[13px] font-semibold leading-6" title={name}>
                {name}
              </div>
            </foreignObject>
          </g>
        )
      })}
      <g transform="translate(200 108)">
        <Mark size={48} />
      </g>
    </svg>
  )
}

export function SignalCard({ origin, servers }: { origin: string; servers: UpstreamView[] }) {
  const items = summary(servers)
  return (
    <section className="panel hero-card grid items-center gap-4 p-5 md:p-7 lg:grid-cols-12 lg:gap-7">
      <div className="min-w-0 lg:col-span-5">
        <h2 className="mono-label large mb-3">{m.servers_link()}</h2>
        <ConnectionTicket origin={origin} />
        <p className="hint mt-4">{m.servers_help()}</p>
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button className="group px-0 text-start" variant="ghost">
              {m.servers_single()}
              <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="hint">{m.servers_single_help()}</CollapsibleContent>
        </Collapsible>
        {items.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2" aria-live="polite">
            {items.map((item) => (
              <span className="mono-label chip" key={item.status} data-status={item.status}>
                {item.text}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="hidden lg:col-span-7 lg:block">
        <SignalMap
          servers={servers}
          description={items.length ? items.map((i) => i.text).join(' · ') : m.servers_nothing()}
        />
      </div>
    </section>
  )
}

export function Readout({
  counts,
  compact = false,
}: {
  counts: UpstreamView['counts']
  compact?: boolean
}) {
  if (!counts) {
    return null
  }
  const entries = (
    [
      [counts.tools, m.common_tools_label, m.common_tools],
      [counts.prompts, m.common_prompts_label, m.common_prompts],
      [counts.resources, m.common_resources_label, m.common_resources],
    ] as const
  ).filter(([n]) => n > 0)
  if (entries.length === 0) {
    return null
  }
  const format = new Intl.NumberFormat(getLocale())
  return compact ? (
    <span className="font-mono text-xs tabular-nums">
      {entries.map(([count, , full]) => full({ count })).join(' · ')}
    </span>
  ) : (
    <dl className="flex flex-wrap gap-x-6 gap-y-2">
      {entries.map(([count, label]) => (
        <div key={label()} className="flex flex-col-reverse gap-1">
          <dt className="mono-label">{label()}</dt>
          <dd className="font-mono text-[28px] leading-none font-semibold tabular-nums">
            {format.format(count)}
          </dd>
        </div>
      ))}
    </dl>
  )
}
