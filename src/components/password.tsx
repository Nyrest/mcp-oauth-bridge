import { useState } from 'react'
import * as m from '@/paraglide/messages.js'
import { Field } from './common'

export function usePasswordCheck(label = m.common_password()) {
  const [error, setError] = useState('')
  function valid(data: FormData) {
    const password = String(data.get('password'))
    const problem =
      password.length < 8 || password.length > 128
        ? m.errors_password_length()
        : password !== data.get('confirm')
          ? m.errors_password_match()
          : ''
    setError(problem)
    return !problem
  }
  const fields = (
    <>
      <Field
        name="password"
        label={label}
        type="password"
        autoComplete="new-password"
        required
        onChange={() => setError('')}
      />
      <Field
        name="confirm"
        label={m.common_confirm_password()}
        type="password"
        autoComplete="new-password"
        required
        error={error}
        onChange={() => setError('')}
      />
    </>
  )
  return { valid, fields }
}
