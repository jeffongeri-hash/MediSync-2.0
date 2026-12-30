# MediSync design direction

How we build every MediSync page from now on. The result must be polished enough for seed investors and professional healthcare companies. This document replaces older guidance, including `docs/DESIGN_SYSTEM.md`, wherever they conflict.

## Landing page

The landing page (`/`, `app/page.tsx`) is the opening page and sets the style for the whole product.

- Use one continuous, full-page, glossy, interactive liquid-chrome WebGL background: `LiquidBackground` in `app/liquid-background.tsx` and `app/liquid-background.css`.
- Light mode is icy blue and silver. Dark mode is navy and steel.
- The background leaves soft ripples behind the cursor or a finger and drifts slowly with scrolling.
- Keep the calm zone behind the hero text so headlines and calls to action stay easy to read. Lower sections sit on solid panels.
- Keep the static fallback images in `public/images/` and show a still frame when the user prefers reduced motion.
- That decorative background is the one approved use of shaded, glossy material. Don't spread moving liquid behind clinical data on `/demo`, `/sidebar`, `/embed/ehr` or the working screens.

## Page layouts

**Site pages.** `/demo` and `/sidebar` reuse the landing page's format. Build new site and demonstration pages from `SiteHeader`, `SiteHero`, `SiteSection`, `ClosingBand` and `SiteFooter` in `app/site-chrome.tsx`, with shared sections from `app/site-sections.tsx`. The EHR embed (`/embed/ehr`) uses the same tokens and components inside the EHR's own screen.

**Working screens.** Intake, reconcile, item review, the findings queue and SMART launch use `AppShell` from `app/app-shell.tsx` and the styles in `app/app-ui.css`: a quiet left navigation rail with counts, a `PageHead`, optional KPI tiles, and grouped content. On phones the rail becomes compact navigation. Show clinical progress with pipelines, segmented meters, rings and cards.

## Visual rules

- **Spacing.** Use one strict grid: 16px within groups and 40px between groups. Use only smaller steps within the system for tight internal details.
- **Corners.** Use one radius grid: 12px for inner surfaces, 20px for cards, 24px for shells and stages, and fully rounded pills.
- **Surfaces.** Separate content with subtle off-white surfaces and soft elevation shadows. Don't use thin grey card borders or internal divider lines.
- **Color.** Use one accent color: blue (`--h-accent`, #1d4ed8 in light mode, #60a5fa in dark mode). Other colors are reserved for status.
- **Typography.** Make text big or bold, not both. Large headings use a moderate weight; bold text stays small.
- **Actions.** Only the primary call to action is high contrast. Keep every secondary action muted.
- **Visuals.** Use bespoke or realistic visuals instead of generic line-art icons and initials placeholders.
- **Status.** Show status as tinted pills with a readable text label, never color alone.
- **States.** Every asynchronous or data-driven view needs skeleton, empty and error states. Use `Skeleton`, `EmptyState` and `ErrorState` from `app/motion-primitives.tsx`, or the equivalents in `app/app-shell.tsx` and `app/app-motion.tsx`.
- **Accessibility and responsiveness.** Keep WCAG AA contrast and visible keyboard focus. Avoid horizontal overflow on desktop and mobile.

## Banned

- Gradient headline text.
- Glowing eyebrow pills.
- The default 50/50 hero plus four-box bento layout.
- Glassmorphism.
- Raw spreadsheet-style tables.

## Motion

- Implement motion with CSP-safe CSS, `data-*` attributes and the Web Animations API. No inline styles (`style=` props or attributes that write presentation styles).
- Respect `prefers-reduced-motion`: skip or finish animations and show the final state. Use the helpers in `app/motion-primitives.tsx` and `app/app-motion.tsx`.
- Reuse this motion vocabulary:
  - Sliding pills for selected tabs and filters (`SlidingPillTrack`).
  - Morphing buttons that change to a progress or success state (`InsertNoteAction`, `Submit`).
  - Rolling counters (`RollingCounter`).
  - FLIP transitions when layout changes (`useFlipLayout`, `FlipGroup`).
  - The segmented reconciled-resources meter with staggered expansion.
  - The page stack that moves mismatched pages into quarantine.
  - The guided sidebar tour (`app/demo/tour.tsx`): type a question, scan the chart, stream a cited answer, flag medication conflicts and insert into the note.
  - The staged Epic→Cerner transfer (`app/transfer-flow.tsx`, `app/demo/transfer-pipeline.tsx`): identity gate, quarantine, LOINC and RxNorm coding, relabeling for the destination EHR, and arrival. Cerner→Epic runs in reverse.
- Guided tours and replayable transfer animations use built-in synthetic chart data and don't call paid services.

## Themes

Every page supports light and dark themes. Use the shared tokens in `app/home.css`, switched by `:root[data-home-theme="dark"]`. Use `HomeThemeToggle` or `HomeThemeSync` from `app/home-theme-toggle.tsx`. The preference is stored in localStorage under `medisync-home-theme`; light is the default.

## Data

- Use synthetic data only. No real PHI. Demos are not for patient care.
- Render patient names with `formatDisplayName`, and names inside free text with `formatDisplayNamesInText`, from `src/lib/display-name.ts`. "Gonzalo160 Wilford267 Hermiston71" displays as "Gonzalo Hermiston". Formatting is display-only: stored data, identity matching and text sent to the model keep the original values.
- Chest pain uses **NT-proBNP** (LOINC `33762-6`), never BMP.
- Chat answers and the safety panel must read the same chart, so they never disagree about medication conflicts.

## Before shipping a design change

Inspect every design reference Jeff provides, including images and video, and use all that work. Compare the result with his earlier design rejections. Present local desktop and mobile screenshots, and check dark mode. Get Jeff's approval before pushing or publishing the design. Run `npx tsc --noEmit`, `npm run lint`, `npm run build` and `npm test`.

## Lovable sync checklist (January 17, 2027)

Lovable credits renew on January 17, 2027. Until then, the redesign stays off Lovable.

- [ ] Confirm Jeff has approved the current desktop and mobile screenshots.
- [ ] Take the latest approved version of `cursor/medisync-brand-restyle-c266`.
- [ ] Push the landing page to Lovable as the **opening page** (`/`), including the full-page interactive liquid-chrome background, its static fallback images and the calm zone behind the hero text.
- [ ] Push all other routes and their supporting backend code and assets: `/demo`, `/sidebar`, `/embed/ehr`, `/intake`, `/reconcile` (including patient and item pages), `/review` and `/smart`, plus shared chrome, styles and themes.
- [ ] Verify in the Lovable preview: the opening page, navigation, both themes, animations, formatted display names, desktop and mobile layouts, and the content security policy.
- [ ] **Push unpublished. Jeff publishes himself.** Don't publish, change domains or touch billing.
