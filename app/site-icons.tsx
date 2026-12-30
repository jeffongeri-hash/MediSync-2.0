export function ShieldDuotoneIcon() {
  return (
    <svg className="hp-duotone-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 2.75 4.5 5.8v5.55c0 4.86 3.18 9.25 7.5 10.65 4.32-1.4 7.5-5.79 7.5-10.65V5.8L12 2.75Z"
        fill="#DBEAFE"
      />
      <path
        d="M12 4.6 6.25 6.95v4.35c0 3.74 2.43 7.12 5.75 8.27 3.32-1.15 5.75-4.53 5.75-8.27V6.95L12 4.6Z"
        fill="#1D4ED8"
      />
      <path
        d="m9.4 11.9 1.75 1.75 3.65-3.65"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SidebarDuotoneIcon() {
  return (
    <svg className="hp-duotone-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="4.5" fill="#DBEAFE" />
      <rect x="13" y="6.5" width="5.5" height="11" rx="2" fill="#1D4ED8" />
      <rect x="5.5" y="7.5" width="5.5" height="2" rx="1" fill="#1D4ED8" />
      <rect x="5.5" y="11" width="4" height="2" rx="1" fill="#60A5FA" />
      <rect x="5.5" y="14.5" width="5" height="2" rx="1" fill="#60A5FA" />
    </svg>
  );
}

export function ChartDuotoneIcon() {
  return (
    <svg className="hp-duotone-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="2.5" width="16" height="19" rx="4.5" fill="#DBEAFE" />
      <rect x="7.5" y="7" width="9" height="2.4" rx="1.2" fill="#1D4ED8" />
      <rect x="7.5" y="11.2" width="6.5" height="2.4" rx="1.2" fill="#60A5FA" />
      <rect x="7.5" y="15.4" width="8" height="2.4" rx="1.2" fill="#1D4ED8" />
    </svg>
  );
}

export function TransferDuotoneIcon() {
  return (
    <svg className="hp-duotone-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="4" width="19" height="16" rx="4.5" fill="#DBEAFE" />
      <rect x="5.5" y="8" width="9" height="3" rx="1.5" fill="#1D4ED8" />
      <circle cx="17" cy="9.5" r="1.75" fill="#60A5FA" />
      <rect x="9.5" y="13.5" width="9" height="3" rx="1.5" fill="#1D4ED8" />
      <circle cx="7" cy="15" r="1.75" fill="#60A5FA" />
    </svg>
  );
}

export type StatusTone = "verified" | "blocked" | "caution" | "neutral";

const DOT: Record<StatusTone, string> = {
  verified: "hp-dot-green",
  blocked: "hp-dot-red",
  caution: "hp-dot-amber",
  neutral: "hp-dot-blue",
};

export function StatusPill({
  tone,
  children,
  testId,
}: {
  tone: StatusTone;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <span className={`hp-status-pill hp-status-${tone}`} data-testid={testId}>
      <span className={`hp-dot ${DOT[tone]}`} aria-hidden="true" />
      {children}
    </span>
  );
}
