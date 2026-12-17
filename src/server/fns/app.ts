import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { getAuth, hasOwner } from '../auth'
import { getAppSecret } from '../crypto'

export const getAppStatus = createServerFn({ method: 'GET' }).handler(async () => {
  const request = getRequest()
  const { origin } = new URL(request.url)
  if (!getAppSecret()) {
    return { secretOk: false, hasOwner: false, signedIn: false, origin }
  }
  if (!(await hasOwner())) {
    return { secretOk: true, hasOwner: false, signedIn: false, origin }
  }
  const auth = await getAuth(request)
  const session = await auth.api.getSession({ headers: request.headers })
  return { secretOk: true, hasOwner: true, signedIn: Boolean(session), origin }
})
