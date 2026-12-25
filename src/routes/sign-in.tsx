import { useMutation } from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { KeyRound } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { Field, PendingButton, Standalone } from '@/components/common'
import { authClient } from '@/lib/auth-client'
import * as m from '@/paraglide/messages.js'

export const Route = createFileRoute('/sign-in')({ component: SignIn })

function signedIn(data: object) {
  toast.success(m.sign_in_done())
  // Better Auth follows its own signed OAuth continuation.
  if ('redirect' in data && data.redirect) {
    return
  }
  const path = new URLSearchParams(window.location.search).get('redirect') ?? '/'
  const next = URL.parse(path, window.location.origin)
  if (
    next &&
    next.origin === window.location.origin &&
    (['/', '/add', '/import', '/apps', '/activity', '/settings', '/oauth/consent'].includes(
      next.pathname,
    ) ||
      next.pathname.startsWith('/servers/'))
  ) {
    window.location.replace(next.href)
  } else {
    window.location.replace('/')
  }
}

function SignIn() {
  const canUsePasskey = useHydrated() && Boolean(window.PublicKeyCredential)
  const form = useRef<HTMLFormElement>(null)
  const signIn = useMutation({
    mutationFn: async (method: 'password' | 'passkey') => {
      const data = new FormData(form.current ?? undefined)
      const result =
        method === 'passkey'
          ? await authClient.signIn.passkey()
          : await authClient.signIn.email({
              email: String(data.get('email')).trim(),
              password: String(data.get('password')),
            })
      if (result.error || !result.data) {
        throw new Error()
      }
      signedIn(result.data)
    },
    onError: (_, method) =>
      toast.error(method === 'passkey' ? m.errors_passkey() : m.errors_sign_in()),
  })

  useEffect(() => {
    let active = true
    async function autofill() {
      if (
        !window.PublicKeyCredential ||
        !(await PublicKeyCredential.isConditionalMediationAvailable?.()) ||
        !active
      ) {
        return
      }
      const result = await authClient.signIn.passkey({ autoFill: true })
      if (active && result.data && !result.error) {
        signedIn(result.data)
      }
    }
    // Dismissing the browser's optional passkey suggestion isn't a failed sign-in.
    void autofill().catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  return (
    <Standalone intro="signin" title={m.sign_in_title()}>
      {canUsePasskey && (
        <div className="grid gap-5 mb-5">
          <PendingButton
            type="button"
            variant="outline"
            disabled={signIn.isPending}
            pending={signIn.isPending && signIn.variables === 'passkey'}
            onClick={() => signIn.mutate('passkey')}
          >
            <KeyRound />
            {m.sign_in_passkey()}
          </PendingButton>

          <div className="mono-label flex items-center gap-4 text-muted-foreground">
            <span className="flex-1 border-t" />
            {m.sign_in_or()}
            <span className="flex-1 border-t" />
          </div>
        </div>
      )}
      <form
        method="post"
        ref={form}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          signIn.mutate('password')
        }}
      >
        <Field
          label={m.common_email()}
          type="email"
          name="email"
          autoComplete="username webauthn"
          required
        />
        <Field
          label={m.common_password()}
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
        {signIn.isError && (
          <p role="alert" className="text-sm text-destructive">
            {signIn.variables === 'password' ? m.errors_sign_in() : m.errors_passkey()}
          </p>
        )}
        <div className="grid gap-3">
          <PendingButton
            disabled={signIn.isPending}
            pending={signIn.isPending && signIn.variables === 'password'}
          >
            {m.sign_in_title()}
          </PendingButton>
        </div>
      </form>
    </Standalone>
  )
}
