interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * The keizquery mark: an amber database cylinder forms the stem of a K, with
 * a query caret at the lower arm. Geometry matches public/brand/keizquery-icon.svg.
 */
export function BrandMark({ size = 26, className }: BrandMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1024 1024"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect x="64" y="64" width="896" height="896" rx="204" fill="#11151b" />
      <rect
        x="70"
        y="70"
        width="884"
        height="884"
        rx="198"
        fill="none"
        stroke="#2d3540"
        strokeWidth="8"
      />

      <path
        d="M292 300 A86 36 0 0 1 464 300 L464 724 A86 36 0 0 1 292 724 Z"
        fill="#e8a33d"
      />
      <ellipse cx="378" cy="300" rx="86" ry="36" fill="#f6bf6d" />
      <g fill="none" stroke="#0f1318" strokeWidth="20">
        <path d="M292 430 A86 36 0 0 0 464 430" />
        <path d="M292 566 A86 36 0 0 0 464 566" />
      </g>

      <rect
        x="424"
        y="452"
        width="408"
        height="120"
        rx="60"
        fill="#e9edf3"
        transform="rotate(-45 424 512)"
      />
      <rect
        x="424"
        y="452"
        width="408"
        height="120"
        rx="60"
        fill="#e9edf3"
        transform="rotate(45 424 512)"
      />

      <rect x="664" y="724" width="104" height="104" rx="26" fill="#e8a33d" />
      <path
        d="M700 754 L730 776 L700 798"
        fill="none"
        stroke="#0f1318"
        strokeWidth="15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
