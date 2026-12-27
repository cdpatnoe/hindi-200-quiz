# Shabda (शब्द) — Versioning, Accessibility & Release Conventions

Follow Semantic Versioning (`MAJOR.MINOR.PATCH`) for `package.json`:

- **Minor (2nd dot, e.g. `1.0.0` → `1.1.0`):** New quiz modes, audio/UX features, or vocabulary/sentence additions. Reset patch to `0`.
- **Patch (3rd dot, e.g. `1.1.4` → `1.1.5`):** Bug fixes, CSS/contrast/accessibility fixes, or small polish.
- **Major (1st dot, e.g. `1.x.x` → `2.0.0`):** Breaking schema changes or major redesigns.

## Accessibility Validation Policy

Always validate UI changes with **`axe-core`** (`npm run test:a11y`, powered by `scripts/a11y_audit.py`) across:

- WCAG 2.0 / 2.1 / 2.2 Level A, AA, and `best-practice` tags in both **light and dark** color schemes.
- Mobile (`390×844`, `has_touch: true`, `pointer: coarse` ≥ `48×48px` targets) and desktop (`1280×800`).
- Every study mode (`Quiz`, `Cards`, `Type` + Devanagari script tiles, `Words` with expanded sentence) and the `Settings` `<dialog>`.
- `320px` reflow (WCAG 1.4.10), keyboard skip-link & dialog focus return, `prefers-reduced-motion`, and `forced-colors: active`.
- **Screen-reader handoff smoke test:** Playwright `aria_snapshot()`, CDP `Accessibility.getFullAXTree` / `getPartialAXTree` (roles, names, `aria-describedby`, `modal: true`), `lang="hi"` checks, and `MutationObserver` on `[aria-live]` announcements.

## Release Checklist

1. Bump `"version"` in `package.json`.
2. Bump `CACHE_NAME` in `public/sw.js` (e.g. `shabda-hindi-offline-v6` → `v7`) so returning offline Android clients immediately refresh. (Bump `AUDIO_CACHE_NAME` too only when MP3 clips change.)
3. Run the matching verification before pushing to `main` (auto-deploys to GitHub Pages):
   - **UI / HTML / CSS / interaction / DOM-affecting changes:** `npm test && npm run lint && npm run build && npm run test:a11y`.
   - **Pure logic changes** (`src/lib/*`, `tests/*`, docs/config, no markup/style/rendered-control changes): `npm test && npm run lint && npm run build` (skip `test:a11y` unless the change alters rendered DOM states, labels, or controls).
