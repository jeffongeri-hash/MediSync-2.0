"use client";

import { useEffect, useSyncExternalStore } from "react";

type HomeTheme = "light" | "dark";

const STORAGE_KEY = "medisync-home-theme";
const THEME_EVENT = "medisync-home-theme-change";

function readClientTheme(): HomeTheme {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function subscribeTheme(onStoreChange: () => void): () => void {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(THEME_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(THEME_EVENT, onStoreChange);
  };
}

function SunDuotoneIcon() {
  return (
    <svg className="home-theme-icon" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="4.25" fill="#F59E0B" />
      <g fill="#FCD34D">
        <rect x="9.15" y="1.5" width="1.7" height="2.6" rx="0.85" />
        <rect x="9.15" y="15.9" width="1.7" height="2.6" rx="0.85" />
        <rect x="1.5" y="9.15" width="2.6" height="1.7" rx="0.85" />
        <rect x="15.9" y="9.15" width="2.6" height="1.7" rx="0.85" />
        <rect x="3.8" y="3.8" width="2.2" height="1.7" rx="0.85" transform="rotate(45 4.9 4.65)" />
        <rect x="14" y="14" width="2.2" height="1.7" rx="0.85" transform="rotate(45 15.1 14.85)" />
        <rect x="14" y="3.8" width="2.2" height="1.7" rx="0.85" transform="rotate(-45 15.1 4.65)" />
        <rect x="3.8" y="14" width="2.2" height="1.7" rx="0.85" transform="rotate(-45 4.9 14.85)" />
      </g>
    </svg>
  );
}

function MoonDuotoneIcon() {
  return (
    <svg className="home-theme-icon" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" fill="#E8F0FE" />
      <path
        d="M12.95 12.95A5.3 5.3 0 0 1 7.05 7.05a5.35 5.35 0 0 1 .95-3.05 5.8 5.8 0 1 0 8 8 5.35 5.35 0 0 1-3.05.95Z"
        fill="#1D4ED8"
      />
      <circle cx="13.75" cy="6.25" r="1.1" fill="#60A5FA" />
    </svg>
  );
}

export function HomeThemeToggle() {
  const theme = useSyncExternalStore<HomeTheme>(subscribeTheme, readClientTheme, () => "light");

  useEffect(() => {
    document.documentElement.dataset.homeTheme = theme;
  }, [theme]);

  function toggleTheme() {
    const next: HomeTheme = theme === "light" ? "dark" : "light";
    document.documentElement.dataset.homeTheme = next;
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    window.dispatchEvent(new Event(THEME_EVENT));
  }

  return (
    <button
      type="button"
      className="home-theme-switch"
      data-theme={theme}
      data-testid="home-theme-toggle"
      onClick={toggleTheme}
      aria-pressed={theme === "dark"}
      aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
      title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
    >
      <span className="home-theme-thumb" aria-hidden="true" />
      <span className="home-theme-slot home-theme-slot-sun" aria-hidden="true">
        <SunDuotoneIcon />
      </span>
      <span className="home-theme-slot home-theme-slot-moon" aria-hidden="true">
        <MoonDuotoneIcon />
      </span>
    </button>
  );
}

/** Applies the stored theme on pages that may not render the toggle. */
export function HomeThemeSync() {
  const theme = useSyncExternalStore<HomeTheme>(subscribeTheme, readClientTheme, () => "light");
  useEffect(() => {
    document.documentElement.dataset.homeTheme = theme;
  }, [theme]);
  return null;
}
