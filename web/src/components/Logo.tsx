/**
 * The Pesa402 mark: three slanted stripes on emerald, traced from the team's logo artwork.
 * Drawn as one stroked path (about 250 bytes) so it stays sharp at any size and costs no request.
 * public/favicon.svg uses the same geometry.
 */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1254 1254" role="img" aria-label="Pesa402">
      <rect width="1254" height="1254" rx="280" fill="#00a86b" />
      <path
        d="M372 645l58 280M552 365l110 513M782 315l46 210"
        stroke="#fff"
        strokeWidth="175"
        strokeLinecap="round"
      />
    </svg>
  )
}
