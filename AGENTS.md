# Shabda (शब्द) — Versioning & Release Conventions

Follow Semantic Versioning (`MAJOR.MINOR.PATCH`) for `package.json`:

- **Minor (2nd dot, e.g. `1.0.0` → `1.1.0`):** New quiz modes, audio/UX features, or vocabulary/sentence additions. Reset patch to `0`.
- **Patch (3rd dot, e.g. `1.0.0` → `1.0.1`):** Bug fixes, CSS/contrast/accessibility fixes, or small polish.
- **Major (1st dot, e.g. `1.x.x` → `2.0.0`):** Breaking schema changes or major redesigns.

## Release Checklist

1. Bump `"version"` in `package.json`.
2. Bump `CACHE_NAME` in `public/sw.js` (e.g. `shabda-hindi-offline-v1` → `v2`) so returning offline Android clients immediately refresh.
3. Run `npm test && npm run lint && npm run build` before pushing to `main` (auto-deploys to GitHub Pages).
