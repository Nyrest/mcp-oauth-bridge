import { z } from 'zod'
import { getAuth } from './auth'
import { upstreamAuth } from './upstream-access'

const callback = z.object({
  state: z.string().regex(/^[\w-]+\.[\w-]{43}$/),
  iss: z.string().optional(),
  code: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
})

function redirect(result: 'done' | 'canceled' | 'failed', id?: string) {
  const search = new URLSearchParams({ signin: result })
  if (result !== 'failed' && id) {
    search.set('server', id)
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: '/?' + search,
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    },
  })
}

function failed(reason: string) {
  // oxlint-disable-next-line no-console -- Workers structured logging
  console.warn(JSON.stringify({ event: 'upstream_sign_in_failed', reason }))
  return redirect('failed')
}

export async function signInCallback(request: Request) {
  try {
    const { origin, searchParams } = new URL(request.url)
    const input = callback.safeParse(Object.fromEntries(searchParams)).data
    if (
      !input ||
      Object.keys(input).some((key) => searchParams.getAll(key).length !== 1) ||
      (input.code && input.error)
    ) {
      return failed('invalid_response')
    }
    const auth = await getAuth(request)
    const owner = await auth.api.getSession({ headers: request.headers })
    if (!owner) {
      return failed('missing_session')
    }
    const [id] = input.state.split('.')
    const result = await upstreamAuth(id).finish({ ...input, origin, session: owner.session.id })
    return result === 'failed' ? failed('rejected') : redirect(result, id)
  } catch {
    return failed('unavailable')
  }
}
