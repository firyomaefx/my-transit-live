interface BrandProps {
  /** Use light ink on dark surfaces such as the footer. */
  tone?: "ink" | "paper";
}

export function BrandMark({ size = 38 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="brand-mark"
    >
      <rect width="64" height="64" rx="18" fill="#13231d" />
      <path
        d="M15 42c7-1 8-8 7-13-1-6 3-10 9-10h11"
        fill="none"
        stroke="#f3eee4"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <circle cx="43" cy="19" r="5.5" fill="#c8ef5a" />
      <circle cx="15" cy="42" r="4.5" fill="#ff6b3d" />
      <circle cx="31" cy="35" r="2.6" fill="#f3eee4" />
    </svg>
  );
}

export function Brand({ tone = "ink" }: BrandProps) {
  return (
    <a href="#top" className={`brand brand--${tone}`} aria-label="MyTransit Live — back to top">
      <BrandMark />
      <span className="brand-word">
        <span className="brand-name">MyTransit</span>
        <span className="brand-live">Live</span>
      </span>
    </a>
  );
}
