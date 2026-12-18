/** Rounded-square swap mark used in the header and anywhere the product name stands alone. */
export function LogoMark() {
  return (
    <svg className="logo-mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="currentColor" />
      <g fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 12.25h13" />
        <path d="M18.5 8.75 22.5 12.25 18.5 15.75" />
        <path d="M23 19.75H10" />
        <path d="M13.5 16.25 9.5 19.75 13.5 23.25" />
      </g>
    </svg>
  );
}

/** Decorative connector between source, MediSync, and destination. Hidden from assistive tech. */
export function FlowArrow() {
  return (
    <span className="flow-arrow" aria-hidden="true">
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
        <path
          d="M7 4.5 12.5 10 7 15.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
