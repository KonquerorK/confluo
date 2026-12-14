/** Marque Confluo : deux flux qui confluent en un seul. */
export function Logo({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 3c0 6 4 7 8 10" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" opacity="0.55" />
      <path d="M20 3c0 6-4 7-8 10" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M12 13v8" stroke="var(--accent)" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}
