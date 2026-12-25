import { queryOptions } from '@tanstack/react-query'
import * as m from '@/paraglide/messages.js'
import { listConnectedApps } from '@/server/fns/apps'
import { getConsentDetails } from '@/server/fns/consent'
import { listUpstreams } from '@/server/fns/upstreams'
import type { ErrorCode, Result, TestResult } from '@/server/types'

const errors = {
  unauthorized: m.errors_unauthorized,
  not_found: m.errors_not_found,
  owner_exists: m.errors_owner_exists,
  slug_taken: m.errors_slug_taken,
  slug_invalid: m.errors_slug_invalid,
  slug_reserved: m.errors_slug_reserved,
  invalid_url: m.errors_invalid_url,
  invalid_input: m.errors_invalid_input,
  app_details_needed: m.errors_app_details,
  credentials_needed: m.errors_credentials_needed,
  sign_in_unavailable: m.errors_sign_in_unavailable,
} satisfies Record<ErrorCode, () => string>

export class RequestError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code)
  }
}

export function unwrap<T>(result: Result<T>) {
  if (!result.ok) {
    throw new RequestError(result.code)
  }
  return result.data
}

export function message(error: unknown) {
  if (error instanceof RequestError) {
    return errors[error.code]()
  }
  if (error instanceof Error && error.message === 'unauthorized') {
    return m.errors_unauthorized()
  }
  return m.errors_unknown()
}

export function testMessage(result: TestResult) {
  if (result.ok) {
    const { tools, prompts, resources } = result.counts
    return [
      m.server_form_success(),
      tools && m.common_tools({ count: tools }),
      prompts && m.common_prompts({ count: prompts }),
      resources && m.common_resources({ count: resources }),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return {
    unreachable: m.errors_unreachable,
    unauthorized: m.errors_token,
    signed_out: m.errors_signed_out,
    not_mcp: m.errors_not_mcp,
    timeout: m.errors_timeout,
    unknown: m.errors_unknown,
  }[result.reason]()
}

export const upstreamKeys = { all: ['servers'] as const }
export const appKeys = { all: ['apps'] as const }
export const consentKeys = {
  all: ['consent'] as const,
  detail: (search: string) => [...consentKeys.all, search] as const,
}

export const upstreamQuery = queryOptions({
  queryKey: upstreamKeys.all,
  queryFn: async () => unwrap(await listUpstreams()),
  staleTime: 15_000,
})
export const appsQuery = queryOptions({
  queryKey: appKeys.all,
  queryFn: async () => unwrap(await listConnectedApps()),
  staleTime: 15_000,
})
export function consentQuery(search: string) {
  return queryOptions({
    queryKey: consentKeys.detail(search),
    queryFn: () => getConsentDetails({ data: { search } }),
    staleTime: Infinity,
    retry: false,
  })
}
