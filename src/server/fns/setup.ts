import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { hasOwner, signUpOwner } from '../auth'
import type { Result } from '../types'

const ownerInput = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email(),
  password: z.string().min(8).max(128),
})

export async function registerOwner(request: Request, input: unknown): Promise<Result<null>> {
  const parsed = ownerInput.safeParse(input)
  if (!parsed.success) {
    return { ok: false, code: 'invalid_input' }
  }
  try {
    const owner = await signUpOwner(request, parsed.data)
    if (owner) {
      return { ok: true, data: null }
    }
  } catch (error) {
    // A concurrent setup can win between the initial check and the unique insert.
    if (!(await hasOwner())) {
      throw error
    }
  }
  return { ok: false, code: 'owner_exists' }
}

export const createOwner = createServerFn({ method: 'POST' })
  .validator(z.object({ name: z.string(), email: z.string(), password: z.string() }))
  .handler(({ data }) => registerOwner(getRequest(), data))
