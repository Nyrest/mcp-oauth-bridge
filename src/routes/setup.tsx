import { useMutation } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { useRef } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { Field, PendingButton, showError, Standalone } from '@/components/common'
import { usePasswordCheck } from '@/components/password'
import * as m from '@/paraglide/messages.js'
import { message, unwrap } from '@/queries/bridge'
import { registerOwner } from '@/server/fns/setup'

export const Route = createFileRoute('/setup')({ component: Setup })

// Keep the server-only registration helper behind a single RPC boundary.
const submitSetup = createServerFn({ method: 'POST' })
  .validator(z.object({ name: z.string(), email: z.string(), password: z.string() }))
  .handler(({ data }) => registerOwner(getRequest(), data))

function Setup() {
  const form = useRef<HTMLFormElement>(null)
  const password = usePasswordCheck()
  const create = useMutation({
    mutationFn: async () => {
      const data = new FormData(form.current ?? undefined)
      unwrap(
        await submitSetup({
          data: {
            name: String(data.get('name')).trim(),
            email: String(data.get('email')).trim(),
            password: String(data.get('password')),
          },
        }),
      )
    },
    onError: showError,
    onSuccess: () => {
      toast.success(m.setup_created())
      window.location.replace('/')
    },
  })
  return (
    <Standalone title={m.setup_title()} description={m.setup_owner()}>
      <form
        method="post"
        ref={form}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          if (password.valid(new FormData(event.currentTarget))) {
            create.mutate()
          }
        }}
      >
        <Field name="name" label={m.common_name()} autoComplete="name" required maxLength={200} />
        <Field
          name="email"
          label={m.common_email()}
          type="email"
          autoComplete="username"
          required
        />
        {password.fields}
        {create.isError && (
          <p role="alert" className="text-sm text-destructive">
            {message(create.error)}
          </p>
        )}
        <PendingButton pending={create.isPending}>{m.setup_submit()}</PendingButton>
      </form>
    </Standalone>
  )
}
