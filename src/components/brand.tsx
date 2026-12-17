import * as m from '@/paraglide/messages.js'

export function Mark({ size = 32 }: { size?: number }) {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <rect width="32" height="32" fill="var(--ink)" />
      <path d="M8 20C8 10 24 10 24 20" fill="none" stroke="var(--signal)" strokeWidth="3" />
      <path d="M12 14v6M16 13v7M20 14v6" stroke="var(--signal)" strokeWidth="2" />
      <rect x="3" y="20" width="26" height="3" fill="var(--signal)" />
      <rect x="5" y="23" width="3" height="5" fill="var(--signal)" />
      <rect x="24" y="23" width="3" height="5" fill="var(--signal)" />
    </svg>
  )
}

export function Logo() {
  return (
    <span className="wordmark flex shrink-0 items-center gap-2">
      <Mark />
      {m.common_app_name()}
    </span>
  )
}
