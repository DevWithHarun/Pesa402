/** Three stripes: one payment, split three ways. Same mark as public/favicon.svg. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="Pesa402">
      <rect width="32" height="32" rx="9" fill="#047857" />
      <rect x="7" y="8" width="18" height="4" rx="2" fill="#ffffff" />
      <rect x="7" y="14" width="13" height="4" rx="2" fill="#a7f3d0" />
      <rect x="7" y="20" width="8" height="4" rx="2" fill="#6ee7b7" />
    </svg>
  )
}
