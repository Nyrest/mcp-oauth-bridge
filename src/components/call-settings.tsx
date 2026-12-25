import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { unwrap } from '@/queries/bridge'
import { callKeys, callSettingsQuery, callUsageQuery } from '@/queries/calls'
import { clearCalls, updateCallSettings } from '@/server/fns/calls'
import { callLimits } from '@/server/types'
import type { CallSettings } from '@/server/types'
import { Confirm, Field, PendingButton, showError } from './common'

function Choice({
  label,
  help,
  ...props
}: {
  label: string
  help: string
  checked: boolean
  disabled: boolean
  onCheckedChange: (value: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-5">
      <div className="min-w-0">
        <label htmlFor={id} className="font-semibold">
          {label}
        </label>
        <p id={id + '-help'} className="hint mt-1">
          {help}
        </p>
      </div>
      <Switch id={id} aria-describedby={id + '-help'} className="mt-0.5 shrink-0" {...props} />
    </div>
  )
}

const limits = [
  ['days', m.call_log_max_days],
  ['maxCalls', m.call_log_max_calls],
  ['maxMegabytes', m.call_log_max_size],
  ['detailKilobytes', m.call_log_max_detail],
] as const
type Limit = (typeof limits)[number][0]

function text(value: number | null) {
  return value === null ? '' : String(value)
}

function drafts(settings: CallSettings): Record<Limit, string> {
  return {
    days: text(settings.days),
    maxCalls: text(settings.maxCalls),
    maxMegabytes: text(settings.maxMegabytes),
    detailKilobytes: text(settings.detailKilobytes),
  }
}

function LimitsForm({
  settings,
  pending,
  onSave,
}: {
  settings: CallSettings
  pending: boolean
  onSave: (next: CallSettings) => void
}) {
  const [values, setValues] = useState(() => drafts(settings))
  // Lower limits delete records, so ask first.
  const [confirming, setConfirming] = useState<CallSettings | null>(null)
  const saved = drafts(settings)
  const format = new Intl.NumberFormat(getLocale())
  function read(key: Limit) {
    return values[key].trim() ? Number(values[key]) : null
  }
  const next = {
    ...settings,
    days: read('days'),
    maxCalls: read('maxCalls'),
    maxMegabytes: read('maxMegabytes'),
    detailKilobytes: read('detailKilobytes') ?? settings.detailKilobytes,
  }
  const lowers = (['days', 'maxCalls', 'maxMegabytes'] as const).some(
    (key) => (next[key] ?? Infinity) < (settings[key] ?? Infinity),
  )
  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (lowers) {
          setConfirming(next)
        } else {
          onSave(next)
        }
      }}
    >
      <div>
        <h3 className="font-semibold">{m.call_log_limits()}</h3>
        <p className="hint mt-1">{m.call_log_limits_help()}</p>
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-3">
        {limits.map(([key, label]) => {
          if (key === 'detailKilobytes' && !(settings.record && settings.details)) {
            return null
          }
          const { min, max } = callLimits[key]
          return (
            <div key={key} className={key === 'detailKilobytes' ? 'sm:col-span-full' : ''}>
              <Field
                label={label()}
                type="number"
                inputMode="numeric"
                min={min}
                max={max}
                step={1}
                required={key === 'detailKilobytes'}
                value={values[key]}
                placeholder={key === 'detailKilobytes' ? undefined : m.call_log_no_limit()}
                help={m.call_log_range({ min: format.format(min), max: format.format(max) })}
                onChange={(event) => setValues({ ...values, [key]: event.target.value })}
              />
            </div>
          )
        })}
      </div>
      <PendingButton
        className="justify-self-start"
        pending={pending}
        disabled={limits.every(([key]) => values[key] === saved[key])}
      >
        {m.common_save()}
      </PendingButton>
      {confirming && (
        <Confirm
          title={m.call_log_shorter_title()}
          description={m.call_log_shorter_help()}
          action={m.common_save()}
          pending={pending}
          onConfirm={() => onSave(confirming)}
          onClose={() => setConfirming(null)}
        />
      )}
    </form>
  )
}

function Usage() {
  const { data } = useSuspenseQuery(callUsageQuery)
  const locale = getLocale()
  const megabytes = data.bytes / 1_000_000
  return (
    <p className="hint font-mono">
      {m.call_log_usage({
        count: new Intl.NumberFormat(locale).format(data.count),
        size: new Intl.NumberFormat(locale, {
          style: 'unit',
          unit: 'megabyte',
          maximumFractionDigits: megabytes < 10 ? 2 : 0,
        }).format(megabytes),
      })}
    </p>
  )
}

export function CallLogSettings() {
  const client = useQueryClient()
  const { data } = useSuspenseQuery(callSettingsQuery)
  const [clearing, setClearing] = useState(false)
  const [saves, setSaves] = useState(0)
  const save = useMutation({
    mutationFn: async (next: CallSettings) => unwrap(await updateCallSettings({ data: next })),
    onSuccess: async (saved) => {
      const limitsChanged = limits.some(([key]) => saved[key] !== data[key])
      client.setQueryData(callSettingsQuery.queryKey, saved)
      await client.invalidateQueries({ queryKey: callKeys.all })
      if (limitsChanged) {
        // Start the form again from what was saved, which also closes its question.
        setSaves((count) => count + 1)
      }
      toast.success(m.common_saved())
    },
    onError: showError,
  })
  const clear = useMutation({
    mutationFn: async () => unwrap(await clearCalls()),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: callKeys.all })
      setClearing(false)
      toast.success(m.call_log_cleared())
    },
    onError: showError,
  })
  const shown = save.isPending ? save.variables : data
  return (
    <div className="grid gap-6">
      <Choice
        label={m.call_log_record()}
        help={m.call_log_record_help()}
        checked={shown.record}
        disabled={save.isPending}
        onCheckedChange={(record) => save.mutate({ ...data, record })}
      />
      <Choice
        label={m.call_log_details()}
        help={m.call_log_details_help()}
        checked={shown.record && shown.details}
        disabled={save.isPending || !shown.record}
        onCheckedChange={(details) => save.mutate({ ...data, details })}
      />
      <LimitsForm key={saves} settings={data} pending={save.isPending} onSave={save.mutate} />
      <div className="grid gap-3 border-t-2 border-hairline pt-5">
        <Usage />
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" asChild>
            <Link to="/activity">{m.call_log_view()}</Link>
          </Button>
          <Button
            variant="ghost"
            className="text-destructive hover:text-destructive"
            onClick={() => setClearing(true)}
          >
            {m.call_log_clear()}
          </Button>
        </div>
      </div>
      {clearing && (
        <Confirm
          title={m.call_log_clear_title()}
          description={m.call_log_clear_help()}
          action={m.call_log_clear()}
          pending={clear.isPending}
          onConfirm={() => clear.mutate()}
          onClose={() => setClearing(false)}
        />
      )}
    </div>
  )
}
