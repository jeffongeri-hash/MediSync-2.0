# MediSync Design System

One spec for the MediSync UI. Apple Human Interface Guidelines is the base: calm hierarchy, generous whitespace, hairline borders, subtle surface layering, WCAG AA contrast, visible focus, and 44px minimum touch targets. Spacing, grid and responsive rules are drawn from Microsoft Fluent 2, Atlassian, IBM Carbon, Ant Design and Google Material 3, merged onto **one** spacing scale. Do not introduce a second scale or ad-hoc pixel values.

Applied first to the homepage (`app/page.tsx`, `app/home.css`). Other pages still use the older tokens in `app/globals.css`; migrate them to these tokens rather than adding new values.

## Spacing (single 4/8px scale)

| Token | Value | Typical use |
|---|---|---|
| `--space-1` | 4px | icon gaps, tight inline gaps |
| `--space-2` | 8px | chip padding, small gaps |
| `--space-3` | 12px | control padding, compact gaps |
| `--space-4` | 16px | card inner gaps, mobile gutter |
| `--space-6` | 24px | card padding, grid gutter (desktop) |
| `--space-8` | 32px | section heading to content |
| `--space-12` | 48px | mobile section spacing |
| `--space-16` | 64px | desktop page top, section spacing |
| `--space-24` | 96px | desktop spacing between sections |

Hairline borders are 1px. That is a stroke width, not a spacing step.

## Type scale

Family: DM Sans for text, IBM Plex Mono for codes, LOINC numbers and timings (loaded in `app/layout.tsx`).

| Role | Desktop | Mobile | Weight |
|---|---|---|---|
| Display (hero h1) | 48px / 1.08 | 36px | 700 |
| H1 (page title) | 40px | 32px | 700 |
| H2 (section) | 32px / 1.2 | 24px | 700 |
| H3 (card title) | 20px / 1.3 | 20px | 650 |
| Body | 16px / 1.5 | 16px | 400 |
| Lede | 18px / 1.55 | 18px | 400 |
| Caption / eyebrow | 13px | 13px | 600–700 |
| Mono | 13px | 13px | 400–500 |

## Grid and layout

- 12-column grid. Hero splits 7 + 5 on desktop; card rows are 4 × 3 columns.
- Container max width 1200px.
- Gutters: 24px desktop and tablet, 16px mobile.
- Breakpoints (Material 3 adaptive): desktop ≥ 1200px, tablet 768–1199px, mobile < 768px (verified at 390px).
- No horizontal overflow at any breakpoint (`scrollWidth <= clientWidth`).

## Color and surfaces

| Token | Value | Notes |
|---|---|---|
| `--surface-canvas` | #f5f7f8 | cool off-white page |
| `--surface-card` | #ffffff | cards |
| `--surface-subtle` | #f8fafc | inset panels |
| `--surface-accent-soft` | #f0fdfa | teal tint |
| `--border-hairline` | #e2e8f0 | 1px |
| `--border-strong` | #cbd5e1 | secondary button outline |
| `--text-primary` | #0b1220 | 17:1 on canvas |
| `--text-secondary` | #475569 | 7.0:1 on canvas |
| `--accent-primary` | #0f766e | white text on it is 5.47:1 |
| `--accent-strong` | #115e59 | 7.27:1 on accent-soft |
| Warning | #92400e on #fffbeb | 6.84:1 |

No gradients or neon. Elevation is one soft shadow (`--elevation-1`).

## Radius

`--radius-sm` 8px (small cells, tags), `--radius-md` 12px (inset panels), `--radius-lg` 16px (cards), `--radius-pill` 999px (buttons, badges).

## Accessibility

- Text contrast at least 4.5:1 (WCAG AA).
- `:focus-visible` ring: 2px accent, 2px offset.
- Interactive targets at least 44 × 44px (`--target-min`).
- One `h1` per page; sections labelled with `aria-labelledby`.
- Respect `prefers-reduced-motion`.
- Status is never conveyed by color alone (labels accompany warning tints).

## Clinical content rules

- Demo and marketing pages use visual pipelines, cards and indicators, not raw spreadsheet-like tables.
- Chest Pain references NT-proBNP (LOINC 33762-6), never BMP.
- Synthetic data only; previews are labelled as illustrative.
