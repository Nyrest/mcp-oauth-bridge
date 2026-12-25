import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SIGN_IN_CALLBACK_PATH } from '@/lib/sign-in-callback'
import * as m from '@/paraglide/messages.js'
import { Field } from './common'
import { useCopy } from './signal'

/** The client ID and secret of an app the owner created with the server's provider. */
export function AppDetails({
  origin,
  required,
  clientId,
  onClientId,
  scope,
  onScope,
  secretSaved,
  autoFocus,
}: {
  origin: string
  // The server can't set itself up, so signing in depends on these.
  required: boolean
  clientId: string
  onClientId: (value: string) => void
  scope: string
  onScope: (value: string) => void
  secretSaved: boolean
  autoFocus: boolean
}) {
  const { copied, copy } = useCopy()
  const link = origin + SIGN_IN_CALLBACK_PATH
  const label = copied ? m.common_copied() : m.servers_copy()
  return (
    <div className="grid min-w-0 gap-4 border-2 border-dashed border-frame p-4">
      <div className="grid gap-2">
        {required && <h3 className="mono-label">{m.server_form_app_title()}</h3>}
        <p className="hint">
          {required ? m.server_form_app_help() : m.server_form_app_optional_help()}
        </p>
        <div
          role="group"
          aria-label={m.server_form_app_link()}
          className="flex items-center gap-2 border-2 border-frame ps-3"
        >
          <span className="min-w-0 flex-1 py-2 font-mono text-[13px] leading-snug select-all [overflow-wrap:anywhere]">
            {link}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label={label}
            title={label}
            onClick={() => void copy(link)}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </div>
      </div>
      <Field
        label={m.server_form_client_id()}
        required
        autoFocus={autoFocus}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        className="font-mono"
        value={clientId}
        onChange={(event) => onClientId(event.target.value)}
      />
      <Field
        label={m.server_form_client_secret()}
        name="client-secret"
        type="password"
        autoComplete="new-password"
        placeholder={secretSaved ? m.server_form_client_secret_saved() : undefined}
        help={m.server_form_client_secret_help()}
      />
      <Field
        label={m.server_form_scope()}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        className="font-mono"
        value={scope}
        help={m.server_form_scope_help()}
        onChange={(event) => onScope(event.target.value)}
      />
    </div>
  )
}
