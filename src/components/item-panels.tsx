import { UriTemplate } from '@modelcontextprotocol/sdk/shared/uriTemplate.js'
import { ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { inputFields, needsJson, parseArguments, toArguments } from '@/lib/tool-input'
import type { InputField, InputProblem } from '@/lib/tool-input'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { useRequest } from '@/queries/explore'
import { callServerTool, getServerPrompt, readServerResource } from '@/server/fns/explore'
import type {
  JsonObject,
  PromptItem,
  ResourceContent,
  ResourceItem,
  TemplateItem,
  ToolItem,
  ToolOutput,
} from '@/server/types'
import { AnswerField } from './answer-field'
import { Confirm } from './common'
import { BlockView, CodeBlock, CopyButton, Reply, ResourceView, RunBar } from './reply'

function Description({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 360 || text.split('\n').length > 6
  return (
    <div>
      <p
        className={
          'whitespace-pre-line [overflow-wrap:anywhere] ' + (long && !open ? 'line-clamp-5' : '')
        }
      >
        {text}
      </p>
      {long && (
        <Button
          type="button"
          variant="ghost"
          className="px-0"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? m.explore_less() : m.explore_more()}
        </Button>
      )}
    </div>
  )
}

export type ItemToggle = {
  enabled: boolean
  label: string
  onToggle: (enabled: boolean) => void
}

function Panel({
  title,
  id,
  description,
  tags,
  toggle,
  children,
}: {
  title?: string
  // The exact name or address apps use.
  id: string
  description?: string
  tags?: ReactNode
  toggle?: ItemToggle
  children: ReactNode
}) {
  return (
    <div className="grid min-w-0 gap-5 p-5 md:p-6">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2
              className={
                title
                  ? 'text-xl font-bold [overflow-wrap:anywhere]'
                  : 'font-mono text-lg font-semibold [overflow-wrap:anywhere]'
              }
            >
              {title ?? id}
            </h2>
            {title && (
              <p className="mt-1 font-mono text-[13px] text-muted-foreground select-all [overflow-wrap:anywhere]">
                {id}
              </p>
            )}
          </div>
          {toggle && (
            <div className="flex shrink-0 items-center gap-2 pt-0.5">
              {!toggle.enabled && (
                <span className="mono-label chip" data-status="off">
                  {m.servers_off()}
                </span>
              )}
              <Switch
                checked={toggle.enabled}
                aria-label={toggle.label}
                onCheckedChange={toggle.onToggle}
              />
            </div>
          )}
        </div>
        {toggle && !toggle.enabled && <p className="hint">{m.items_off_help()}</p>}
        {tags && <div className="flex flex-wrap gap-2 empty:hidden">{tags}</div>}
        {description && <Description text={description} />}
      </header>
      {children}
    </div>
  )
}

function useAnswers(fields: InputField[]) {
  const [answers, setAnswers] = useState(() =>
    Object.fromEntries(fields.map((field) => [field.name, field.initial])),
  )
  const [problems, setProblems] = useState<Record<string, InputProblem>>({})
  return {
    answers,
    /** The arguments to send, or null after marking what needs fixing. */
    collect: () => {
      const result = toArguments(fields, answers)
      setProblems(result.problems)
      return Object.keys(result.problems).length ? null : result.args
    },
    inputs: fields.map((field) => (
      <AnswerField
        key={field.name}
        field={field}
        value={answers[field.name] ?? ''}
        problem={problems[field.name]}
        onChange={(value) => {
          setAnswers({ ...answers, [field.name]: value })
          const { [field.name]: _fixed, ...rest } = problems
          setProblems(rest)
        }}
      />
    )),
  }
}

function toolText(output: ToolOutput) {
  const [only, ...more] = output.content
  if (only?.type === 'text' && !more.length) {
    return only.text
  }
  return JSON.stringify(output.structured ?? output.content, null, 2)
}

export function ToolPanel({
  serverId,
  tool,
  toggle,
}: {
  serverId: string
  tool: ToolItem
  toggle?: ItemToggle
}) {
  const jsonId = useId()
  const fields = inputFields(tool.inputSchema)
  const form = useAnswers(fields)
  const jsonOnly = needsJson(tool.inputSchema)
  // Null while the owner uses the form.
  const [json, setJson] = useState<string | null>(jsonOnly ? '{}' : null)
  const [jsonProblem, setJsonProblem] = useState(false)
  const [confirming, setConfirming] = useState<JsonObject | null>(null)
  const request = useRequest((args: JsonObject, signal) =>
    callServerTool({ data: { id: serverId, name: tool.name, arguments: args }, signal }),
  )

  function submit() {
    const args = json === null ? form.collect() : parseArguments(json)
    setJsonProblem(json !== null && !args)
    if (!args) {
      return
    }
    if (tool.destructive && !tool.readOnly) {
      setConfirming(args)
    } else {
      request.run(args)
    }
  }

  return (
    <Panel
      title={tool.title}
      id={tool.name}
      description={tool.description}
      toggle={toggle}
      tags={
        tool.readOnly ? (
          <span className="mono-label chip">{m.explore_read_only()}</span>
        ) : tool.destructive ? (
          <span className="mono-label chip" data-status="token">
            {m.explore_destructive()}
          </span>
        ) : undefined
      }
    >
      <form
        className="grid min-w-0 gap-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (!request.pending) {
            submit()
          }
        }}
      >
        {json !== null ? (
          <div className="grid gap-2">
            <label htmlFor={jsonId} className="text-sm font-semibold">
              {m.input_json_label()}
            </label>
            <Textarea
              id={jsonId}
              className="min-h-40 font-mono"
              spellCheck={false}
              value={json}
              aria-invalid={jsonProblem}
              onChange={(event) => {
                setJson(event.target.value)
                setJsonProblem(false)
              }}
            />
            {jsonProblem && (
              <p role="alert" className="text-sm text-destructive">
                {m.input_json_object({ example: '{"name": "value"}' })}
              </p>
            )}
          </div>
        ) : fields.length ? (
          form.inputs
        ) : (
          <p className="hint">{m.input_none()}</p>
        )}
        <RunBar label={m.tool_run()} pending={request.pending} stop={request.stop}>
          {fields.length > 0 && !jsonOnly && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setJsonProblem(false)
                setJson(
                  json === null
                    ? JSON.stringify(toArguments(fields, form.answers).args, null, 2)
                    : null,
                )
              }}
            >
              {json === null ? m.input_use_json() : m.input_use_form()}
            </Button>
          )}
        </RunBar>
        {!tool.readOnly && <p className="hint">{m.tool_real()}</p>}
        <p role="status" className="text-sm font-semibold empty:hidden">
          {request.stopped && m.tool_stopped()}
        </p>
      </form>
      <Reply
        reply={request.reply}
        error={request.error}
        failed={(output) => output.isError}
        copyText={toolText}
      >
        {(output) => (
          <>
            {output.content.map((block, index) => (
              <BlockView key={index} block={block} />
            ))}
            {output.structured &&
              (output.content.length ? (
                <Details label={m.reply_data()}>
                  <CodeBlock text={JSON.stringify(output.structured)} label={m.reply_data()} />
                </Details>
              ) : (
                <CodeBlock text={JSON.stringify(output.structured)} label={m.reply_data()} />
              ))}
            {!output.content.length && !output.structured && <p>{m.reply_empty()}</p>}
          </>
        )}
      </Reply>
      <Details label={m.explore_details()}>
        <CodeBlock text={JSON.stringify(tool.inputSchema)} label={m.explore_input_schema()} />
        {tool.outputSchema && (
          <CodeBlock text={JSON.stringify(tool.outputSchema)} label={m.explore_output_schema()} />
        )}
      </Details>
      {confirming && (
        <Confirm
          title={m.tool_confirm_title({ name: tool.title ?? tool.name })}
          description={m.tool_confirm_help()}
          action={m.tool_run()}
          pending={false}
          onConfirm={() => {
            request.run(confirming)
            setConfirming(null)
          }}
          onClose={() => setConfirming(null)}
        />
      )}
    </Panel>
  )
}

export function Details({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Collapsible className="min-w-0">
      <CollapsibleTrigger
        type="button"
        className="under group flex min-h-11 items-center gap-1 text-sm font-semibold"
      >
        {label}
        <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 gap-3 pt-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}

export function PromptPanel({
  serverId,
  prompt,
  toggle,
}: {
  serverId: string
  prompt: PromptItem
  toggle?: ItemToggle
}) {
  const form = useAnswers(
    prompt.arguments.map((argument) => ({ ...argument, kind: 'text', initial: '' })),
  )
  const request = useRequest((args: Record<string, string>, signal) =>
    getServerPrompt({ data: { id: serverId, name: prompt.name, arguments: args }, signal }),
  )
  return (
    <Panel title={prompt.title} id={prompt.name} description={prompt.description} toggle={toggle}>
      <form
        className="grid min-w-0 gap-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (!request.pending && form.collect()) {
            request.run(
              Object.fromEntries(Object.entries(form.answers).filter(([, answer]) => answer)),
            )
          }
        }}
      >
        {form.inputs}
        <RunBar label={m.prompt_run()} pending={request.pending} stop={request.stop} />
      </form>
      <Reply
        reply={request.reply}
        error={request.error}
        copyText={({ messages }) =>
          messages.every(({ content }) => content.type === 'text')
            ? messages
                .map(({ content }) => (content.type === 'text' ? content.text : ''))
                .join('\n\n')
            : JSON.stringify(messages, null, 2)
        }
      >
        {({ messages }) =>
          messages.length ? (
            messages.map(({ role, content }, index) => (
              <div key={index} className="grid min-w-0 gap-2">
                <p className="mono-label text-muted-foreground">
                  {role === 'user' ? m.prompt_user() : m.prompt_assistant()}
                </p>
                <BlockView block={content} />
              </div>
            ))
          ) : (
            <p>{m.reply_empty()}</p>
          )
        }
      </Reply>
    </Panel>
  )
}

function fileSize(bytes: number) {
  const [unit, size] =
    bytes < 1000 ? ['byte', 1] : bytes < 1e6 ? ['kilobyte', 1e3] : ['megabyte', 1e6]
  return new Intl.NumberFormat(getLocale(), {
    style: 'unit',
    unit: String(unit),
    maximumFractionDigits: 1,
  }).format(bytes / Number(size))
}

function useRead(serverId: string) {
  return useRequest((uri: string, signal) =>
    readServerResource({ data: { id: serverId, uri }, signal }),
  )
}

function ResourceReply({ request }: { request: ReturnType<typeof useRead> }) {
  return (
    <Reply
      reply={request.reply}
      error={request.error}
      copyText={(contents) => {
        const [only, ...more] = contents
        return only && 'text' in only && !more.length
          ? only.text
          : JSON.stringify(contents, null, 2)
      }}
    >
      {(contents: ResourceContent[]) =>
        contents.length ? (
          contents.map((content, index) => <ResourceView key={index} content={content} />)
        ) : (
          <p>{m.reply_empty()}</p>
        )
      }
    </Reply>
  )
}

export function ResourcePanel({
  serverId,
  resource,
  toggle,
}: {
  serverId: string
  resource: ResourceItem
  toggle?: ItemToggle
}) {
  const request = useRead(serverId)
  return (
    <Panel
      title={resource.title ?? resource.name}
      id={resource.uri}
      description={resource.description}
      toggle={toggle}
      tags={
        <>
          {resource.mimeType && <span className="mono-label chip">{resource.mimeType}</span>}
          {resource.size !== undefined && (
            <span className="mono-label chip">{fileSize(resource.size)}</span>
          )}
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!request.pending) {
            request.run(resource.uri)
          }
        }}
      >
        <RunBar label={m.resource_open()} pending={request.pending} stop={request.stop} />
      </form>
      <ResourceReply request={request} />
    </Panel>
  )
}

function readTemplate(source: string) {
  try {
    const template = new UriTemplate(source)
    // Parts such as {?page} can be left out. Without {id} the address wouldn't make sense.
    const optional = new Set(
      [...source.matchAll(/\{[?&]([^}]*)\}/g)].flatMap(([, names]) =>
        names.split(',').map((name) => name.replace('*', '').trim()),
      ),
    )
    const fields = [...new Set(template.variableNames)].map(
      (name): InputField => ({ name, required: !optional.has(name), kind: 'text', initial: '' }),
    )
    return { template, fields }
  } catch {
    return null
  }
}

export function TemplatePanel({
  serverId,
  item,
  toggle,
}: {
  serverId: string
  item: TemplateItem
  toggle?: ItemToggle
}) {
  const [parsed] = useState(() => readTemplate(item.uriTemplate))
  const form = useAnswers(parsed?.fields ?? [])
  const request = useRead(serverId)
  function address() {
    return (
      parsed?.template.expand(
        Object.fromEntries(Object.entries(form.answers).filter(([, answer]) => answer)),
      ) ?? ''
    )
  }
  return (
    <Panel
      title={item.title ?? item.name}
      id={item.uriTemplate}
      description={item.description}
      toggle={toggle}
      tags={item.mimeType && <span className="mono-label chip">{item.mimeType}</span>}
    >
      {parsed ? (
        <form
          className="grid min-w-0 gap-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (!request.pending && form.collect()) {
              request.run(address())
            }
          }}
        >
          {form.inputs}
          <div className="flex min-w-0 items-center gap-2 border-2 border-hairline ps-3">
            <span className="min-w-0 flex-1 py-2 font-mono text-[13px] [overflow-wrap:anywhere]">
              {address()}
            </span>
            <CopyButton text={address()} />
          </div>
          <RunBar label={m.resource_open()} pending={request.pending} stop={request.stop} />
        </form>
      ) : (
        <p>{m.resource_template_invalid()}</p>
      )}
      <ResourceReply request={request} />
    </Panel>
  )
}
