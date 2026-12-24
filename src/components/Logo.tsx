export default function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <path className="stroke" pathLength="1" d="M7 38V21a8.5 8.5 0 0 1 17 0v9a8.5 8.5 0 0 0 17 0V13" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
      <circle className="dot" cx="24" cy="10" r="4" fill="currentColor" />
    </svg>
  );
}
