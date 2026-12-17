import { createMiddleware } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { getAuth } from './auth'
import { getAppSecret } from './crypto'

export const requireOwner = createMiddleware({ type: 'function' }).server(async ({ next }) => {
  if (!getAppSecret()) {
    throw new Error('unauthorized')
  }
  const request = getRequest()
  const auth = await getAuth(request)
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    throw new Error('unauthorized')
  }
  return next({ context: { user: session.user, session: session.session } })
})
