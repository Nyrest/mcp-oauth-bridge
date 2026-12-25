import { Check, Copy, Download, ExternalLink, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { message, testMessage } from '@/queries/bridge'
import type { ContentBlock, ResourceContent, ServerReply } from '@/server/types'
import { PendingButton } from './common'
import { useCopy } from './signal'

const longText = 100_000

export function seconds(ms: number) {
  return new Intl.NumberFormat(getLocale(), {
    style: 'unit',
    unit: 'second',
    maximumFractionDigits: ms < 1000 ? 2 : 1,
  }).format(ms / 1000)
}

function formatted(text: string) {
  if (!/^\s*[[{]/.test(text) || text.length > longText) {
    return text
  }
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { copied, copy } = useCopy('text')
  return (
    <Button type="button" size="sm" variant="ghost" onClick={() => void copy(text)}>
      {copied ? <Check /> : <Copy />}
      <span aria-live="polite">{copied ? m.common_copied() : (label ?? m.common_copy())}</span>
    </Button>
  )
}

export function CodeBlock({ text, label }: { text: string; label: string }) {
  const shown = formatted(text)
  return (
    <div className="grid min-w-0 gap-2">
      <pre className="code-block" tabIndex={0} aria-label={label}>
        {shown.slice(0, longText)}
      </pre>
      {shown.length > longText && <p className="hint">{m.reply_shortened()}</p>}
    </div>
  )
}

function FileView({ uri, mimeType, data }: { uri?: string; mimeType?: string; data: string }) {
  const type = mimeType ?? 'application/octet-stream'
  const source = `data:${type};base64,${data}`
  const name = uri?.split(/[/\\]/).findLast(Boolean) ?? m.reply_file()
  return (
    <div className="grid min-w-0 justify-items-start gap-2">
      {type.startsWith('image/') ? (
        <img src={source} alt={name} className="max-h-[32rem] max-w-full border-2 border-frame" />
      ) : type.startsWith('audio/') ? (
        <audio controls src={source} className="w-full" />
      ) : null}
      <Button variant="outline" size="sm" asChild>
        <a href={source} download={name}>
          <Download />
          {m.reply_download()}
        </a>
      </Button>
    </div>
  )
}

export function ResourceView({ content }: { content: ResourceContent }) {
  return (
    <div className="grid min-w-0 gap-2">
      <p className="hint font-mono [overflow-wrap:anywhere]">
        {content.uri}
        {content.mimeType && ' · ' + content.mimeType}
      </p>
      {'text' in content ? (
        <CodeBlock text={content.text} label={content.uri} />
      ) : (
        <FileView uri={content.uri} mimeType={content.mimeType} data={content.blob} />
      )}
    </div>
  )
}

export function BlockView({ block }: { block: ContentBlock }) {
  switch (block.type) {
    case 'text':
      return <CodeBlock text={block.text} label={m.reply_title()} />
    case 'resource':
      return <ResourceView content={block.resource} />
    case 'link':
      return (
        <div className="min-w-0 border-2 border-hairline p-3 [overflow-wrap:anywhere]">
          <p className="font-semibold">{block.title ?? block.name}</p>
          {block.description && <p className="hint">{block.description}</p>}
          {/^https?:\/\//i.test(block.uri) ? (
            <a
              className="under inline-flex min-h-11 items-center gap-2 font-mono text-[13px] underline"
              href={block.uri}
              target="_blank"
              rel="noreferrer"
            >
              {block.uri}
              <ExternalLink className="size-4 shrink-0" aria-hidden />
            </a>
          ) : (
            <p className="mt-1 font-mono text-[13px] select-all">{block.uri}</p>
          )}
        </div>
      )
    default:
      return <FileView mimeType={block.mimeType} data={block.data} />
  }
}

function Elapsed() {
  const [now, setNow] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setNow(Date.now() - start), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="hint font-mono tabular-nums">{seconds(Math.round(now / 1000) * 1000)}</span>
}

export function RunBar({
  label,
  pending,
  stop,
  children,
}: {
  label: string
  pending: boolean
  stop: () => void
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <PendingButton pending={pending}>
        {!pending && <Play />}
        {label}
      </PendingButton>
      {pending ? (
        <>
          <Button type="button" variant="outline" onClick={stop}>
            {m.reply_stop()}
          </Button>
          <Elapsed />
        </>
      ) : (
        children
      )}
    </div>
  )
}

/** Shows how one request went. `failed` marks an answer in which the server reports a problem. */
export function Reply<T>({
  reply,
  error,
  failed,
  copyText,
  children,
}: {
  reply?: ServerReply<T>
  error: Error | null
  failed?: (value: T) => boolean
  copyText: (value: T) => string
  children: (value: T) => ReactNode
}) {
  if (error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {message(error)}
      </p>
    )
  }
  if (!reply) {
    return null
  }
  const bad = !reply.ok || failed?.(reply.value) === true
  return (
    <section className="grid min-w-0 gap-3 border-t-2 border-frame pt-5" aria-live="polite">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mono-label chip" data-status={bad ? 'error' : 'ok'}>
          {bad ? m.reply_failed() : m.reply_title()}
        </h3>
        <span className="hint font-mono tabular-nums">{seconds(reply.ms)}</span>
        {reply.ok && (
          <span className="ms-auto">
            <CopyButton text={copyText(reply.value)} />
          </span>
        )}
      </div>
      {reply.ok ? (
        children(reply.value)
      ) : reply.reason === 'rejected' ? (
        <>
          <p>{m.reply_rejected()}</p>
          {reply.detail && <CodeBlock text={reply.detail} label={m.reply_failed()} />}
        </>
      ) : (
        <p>{testMessage({ ok: false, reason: reply.reason })}</p>
      )}
    </section>
  )
}
