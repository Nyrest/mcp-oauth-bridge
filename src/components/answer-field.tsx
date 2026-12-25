import { useId } from 'react'
import type { KeyboardEvent } from 'react'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { InputField, InputProblem } from '@/lib/tool-input'
import * as m from '@/paraglide/messages.js'
import type { Json } from '@/server/types'

const problems = {
  required: m.input_required,
  number: m.input_number,
  integer: m.input_integer,
  json: m.input_json_invalid,
} satisfies Record<InputProblem, () => string>

const inputTypes: Record<string, string> = {
  date: 'date',
  email: 'email',
  uri: 'url',
}

// Answers are JSON, so a string choice always has quotes and can't be mistaken for this.
const unset = 'unset'

function choiceLabel(value: Json) {
  if (typeof value === 'boolean') {
    return value ? m.input_yes() : m.input_no()
  }
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** Enter sends the form and Shift+Enter starts a new line, as in a chat box. */
export function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }
}

export function AnswerField({
  field,
  value,
  problem,
  onChange,
}: {
  field: InputField
  value: string
  problem?: InputProblem
  onChange: (value: string) => void
}) {
  const id = useId()
  const shared = {
    id,
    value,
    'aria-required': field.required,
    'aria-invalid': problem !== undefined,
    'aria-describedby': field.description || problem ? id + '-hint' : undefined,
  }
  const inputType = field.format && inputTypes[field.format]
  return (
    <div className="grid min-w-0 gap-2">
      {/* Names come from the server, so they keep their exact spelling. */}
      <label htmlFor={id} className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">
        {field.name}
        {!field.required && (
          <span className="ms-2 font-sans text-[13px] font-normal text-muted-foreground">
            {m.input_optional()}
          </span>
        )}
      </label>
      {field.kind === 'choice' ? (
        <Select
          value={value || (field.required ? '' : unset)}
          onValueChange={(next) => onChange(next === unset ? '' : next)}
        >
          <SelectTrigger
            id={id}
            className="w-full"
            aria-invalid={shared['aria-invalid']}
            aria-describedby={shared['aria-describedby']}
          >
            <SelectValue placeholder={m.input_choose()} />
          </SelectTrigger>
          <SelectContent>
            {!field.required && <SelectItem value={unset}>{m.input_unset()}</SelectItem>}
            {field.choices?.map((choice) => (
              <SelectItem key={JSON.stringify(choice)} value={JSON.stringify(choice)}>
                {choiceLabel(choice)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : field.kind === 'text' && !inputType ? (
        <Textarea
          {...shared}
          rows={1}
          onKeyDown={sendOnEnter}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : field.kind === 'json' ? (
        <Textarea
          {...shared}
          rows={3}
          spellCheck={false}
          className="font-mono"
          placeholder={m.input_json_placeholder()}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          {...shared}
          type={inputType || 'text'}
          inputMode={field.kind === 'text' ? undefined : 'decimal'}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {shared['aria-describedby'] && (
        <div id={id + '-hint'} className="hint [overflow-wrap:anywhere]">
          {field.description && <p className="whitespace-pre-line">{field.description}</p>}
          {problem && (
            <p role="alert" className="text-destructive">
              {problems[problem]()}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
