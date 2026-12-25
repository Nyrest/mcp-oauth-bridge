import { createFileRoute, Link } from '@tanstack/react-router'
import { FileJson } from 'lucide-react'
import { BackLink, ErrorScreen } from '@/components/common'
import { ServerForm } from '@/components/server-form'
import * as m from '@/paraglide/messages.js'

export const Route = createFileRoute('/add')({
  component: AddServer,
  errorComponent: ErrorScreen,
})

function AddServer() {
  const { status } = Route.useRouteContext()
  const navigate = Route.useNavigate()
  return (
    <div className="mx-auto max-w-2xl">
      <BackLink />
      <h1 className="display page-title mt-2 mb-3" tabIndex={-1}>
        {m.servers_add()}
      </h1>
      <p className="text-muted-foreground">{m.add_description()}</p>
      <p className="mt-1 mb-6">
        <Link
          to="/import"
          className="under inline-flex min-h-11 items-center gap-2 font-semibold underline"
        >
          <FileJson className="size-4 shrink-0" aria-hidden />
          {m.import_open()}
        </Link>
      </p>
      <ServerForm
        origin={status.origin}
        onSaved={(saved) =>
          // Going back from here should skip the finished form.
          navigate({ to: '/servers/$slug', params: { slug: saved.slug }, replace: true })
        }
      />
    </div>
  )
}
