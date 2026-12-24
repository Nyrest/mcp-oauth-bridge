export function validAddress(address: string) {
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) {
    return false
  }
  const { protocol, hostname, username, password, hash } = new URL(address)
  return (
    !username &&
    !password &&
    !hash &&
    (protocol === 'https:' || (protocol === 'http:' && hostname === 'localhost'))
  )
}
