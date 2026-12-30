export type AppIconName =
  | "upload"
  | "reconcile"
  | "review"
  | "launch"
  | "transfer"
  | "sidebar"
  | "record"
  | "identity"
  | "normalize"
  | "edit"
  | "empty"
  | "alert"
  | "lock";

/** Filled duotone glyphs in the landing page's icon family. */
export function AppIcon({ name, size = "md" }: { name: AppIconName; size?: "sm" | "md" | "lg" }) {
  return (
    <svg className="au-icon" data-size={size} viewBox="0 0 24 24" aria-hidden="true">
      {GLYPHS[name]}
    </svg>
  );
}

const soft = "au-icon-soft";
const mid = "au-icon-mid";
const hard = "au-icon-hard";

const GLYPHS: Record<AppIconName, React.ReactNode> = {
  upload: (
    <>
      <rect className={soft} x="3" y="9" width="18" height="12" rx="4" />
      <path
        className={hard}
        d="M12 2.5 6.8 8a1 1 0 0 0 .7 1.7h2.8V15a1.7 1.7 0 0 0 3.4 0V9.7h2.8A1 1 0 0 0 17.2 8Z"
      />
      <rect className={mid} x="7" y="17.5" width="10" height="1.8" rx=".9" />
    </>
  ),
  reconcile: (
    <>
      <rect className={soft} x="2.5" y="3" width="11" height="15" rx="3.5" />
      <rect className={mid} x="10.5" y="6" width="11" height="15" rx="3.5" />
      <rect className={hard} x="13" y="10" width="6" height="2.2" rx="1.1" />
      <rect className={hard} x="13" y="14" width="4" height="2.2" rx="1.1" />
      <rect className={hard} x="5" y="7" width="4" height="2.2" rx="1.1" />
    </>
  ),
  review: (
    <>
      <rect className={soft} x="3" y="3" width="18" height="18" rx="4.5" />
      <circle className={hard} cx="7.5" cy="8.5" r="1.8" />
      <rect className={mid} x="11" y="7.4" width="7" height="2.2" rx="1.1" />
      <circle className={hard} cx="7.5" cy="15.5" r="1.8" />
      <rect className={mid} x="11" y="14.4" width="5" height="2.2" rx="1.1" />
    </>
  ),
  launch: (
    <>
      <rect className={soft} x="2.5" y="4" width="19" height="16" rx="4.5" />
      <rect className={hard} x="5.5" y="7" width="13" height="2.4" rx="1.2" />
      <path className={mid} d="M10 11.5v6l5.5-3Z" />
    </>
  ),
  transfer: (
    <>
      <rect className={soft} x="2.5" y="4" width="19" height="16" rx="4.5" />
      <rect className={hard} x="5.5" y="8" width="9" height="3" rx="1.5" />
      <circle className={mid} cx="17" cy="9.5" r="1.75" />
      <rect className={hard} x="9.5" y="13.5" width="9" height="3" rx="1.5" />
      <circle className={mid} cx="7" cy="15" r="1.75" />
    </>
  ),
  sidebar: (
    <>
      <rect className={soft} x="2.5" y="3.5" width="19" height="17" rx="4" />
      <rect className={hard} x="13" y="6" width="6" height="12" rx="2" />
      <rect className={mid} x="5" y="7" width="6" height="2.2" rx="1.1" />
      <rect className={mid} x="5" y="11" width="4" height="2.2" rx="1.1" />
    </>
  ),
  record: (
    <>
      <path
        className={soft}
        d="M7 2.5h7l5.5 5.5v10a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 18V6A3.5 3.5 0 0 1 7 2.5Z"
      />
      <path className={mid} d="M14 2.5 19.5 8H16a2 2 0 0 1-2-2Z" />
      <rect className={hard} x="7" y="11" width="9" height="2.2" rx="1.1" />
      <rect className={mid} x="7" y="15" width="6" height="2.2" rx="1.1" />
    </>
  ),
  identity: (
    <>
      <path className={soft} d="M12 2.5 4 5.7v5.8c0 5 3.4 9.4 8 10.9 4.6-1.5 8-5.9 8-10.9V5.7Z" />
      <circle className={hard} cx="12" cy="9.8" r="2.6" />
      <path
        className={mid}
        d="M7.8 16.4a4.4 4.4 0 0 1 8.4 0c-1.2 1.5-2.6 2.6-4.2 3.2-1.6-.6-3-1.7-4.2-3.2Z"
      />
    </>
  ),
  normalize: (
    <>
      <rect className={soft} x="2.5" y="3" width="19" height="18" rx="4.5" />
      <rect className={hard} x="6" y="7" width="12" height="2.6" rx="1.3" />
      <rect className={mid} x="6" y="11" width="12" height="2.6" rx="1.3" />
      <rect className={hard} x="6" y="15" width="8" height="2.6" rx="1.3" />
    </>
  ),
  edit: (
    <>
      <rect className={soft} x="3" y="5" width="16" height="16" rx="4" />
      <path className={hard} d="m17.8 2.8 3.4 3.4-9 9-4.2.8.8-4.2Z" />
      <rect className={mid} x="6" y="17" width="9" height="1.8" rx=".9" />
    </>
  ),
  empty: (
    <>
      <rect className={soft} x="3" y="6" width="18" height="15" rx="4.5" />
      <rect className={mid} x="6" y="3" width="12" height="5" rx="2.5" />
      <rect className={hard} x="8.5" y="12" width="7" height="2.4" rx="1.2" />
    </>
  ),
  alert: (
    <>
      <path
        className={soft}
        d="M10.2 3.6a2.1 2.1 0 0 1 3.6 0l8 14A2.1 2.1 0 0 1 20 20.8H4a2.1 2.1 0 0 1-1.8-3.2Z"
      />
      <rect className={hard} x="10.8" y="8.5" width="2.4" height="6.5" rx="1.2" />
      <circle className={hard} cx="12" cy="17.3" r="1.4" />
    </>
  ),
  lock: (
    <>
      <path className={mid} d="M7 10V8a5 5 0 0 1 10 0v2h-2.6V8a2.4 2.4 0 0 0-4.8 0v2Z" />
      <rect className={soft} x="4" y="9.5" width="16" height="12" rx="4" />
      <circle className={hard} cx="12" cy="15.5" r="2.2" />
    </>
  ),
};

export function CheckMark() {
  return (
    <svg className="au-check" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.5 8.4 6.6 11.4 12.6 4.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
      />
    </svg>
  );
}
