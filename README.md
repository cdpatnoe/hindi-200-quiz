# Shabda (शब्द) — Hindi 200 Words Quiz

An offline-first, accessible Progressive Web App (PWA) for Android designed to help you **speak**, **read Devanagari script**, and **retain** the 200 most important daily conversation words in Hindi.

Built with **Vite**, **TypeScript**, **Tailwind CSS v4**, and **Alpine.js**.

## Features

- **4 Study Modes**
  - **Multiple Choice Quiz:** Hindi → English, English → Hindi script, Script → Transliteration, and Mixed modes with smart same-part-of-speech distractors and optional Romanization toggle.
  - **Spaced-Repetition Flashcards:** Leitner box scheduling (`New → Learning → Mastered`) with Reveal, Still Learning, and Got It controls persisted in `localStorage`.
  - **Typing & Devanagari Script Test:** Type English meanings (accepts slash-separated synonyms & optional `"to "` on verbs), romanized transliteration (accents optional), or **Devanagari script** (with nukta hints and an optional syllable/akshara tile builder).
  - **Word Bank:** Searchable, filterable reference of all 200 words with mastery badges and expandable example sentences.
- **Speaking & Listening Practice**
  - **Bundled natural Hindi audio (`hi-IN-SwaraNeural`):** 400 offline-ready MP3 clips (all 200 words + all 200 example sentences, `6.4 MB` total) with normal and **Slow** (`0.68×`, pitch-preserved) playback, cached persistently as you play or all at once from **Settings**.
  - **Hardened Web Speech API fallback:** Used automatically for custom imported JSON word lists, with `voiceschanged` wait, Chromium `cancel()`/`speak()` safeguards, and clear inline diagnostics if no Hindi voice is installed.
  - **Speak & Check** pronunciation shadowing via Web Speech Recognition (`hi-IN`, supported in Chrome for Android).
- **Accessible Indian Heritage Theme (Light & Dark)**
  - Warm Khadi Ivory, Deep Indigo, Burnt Saffron, Peacock Teal, Turmeric Gold, Tulsi Green, and Kumkum Crimson (plus a calm Midnight Indigo & Diya Gold dark mode).
  - Respects `prefers-color-scheme`, supports a quick comfort toggle plus a 3-state (`System` / `Light` / `Dark`) setting with zero flash on load.
  - WCAG AA/AAA verified contrast ratios, non-color status indicators, `lang="hi"` on Devanagari text, semantic landmarks, native `<dialog closedby="any">`, skip link, centralized `aria-live="polite"` announcements, `forced-colors` support, `prefers-reduced-motion`, and ≥48px touch targets on mobile.
- **Offline-First Android PWA**
  - Locally bundled `Noto Sans` (`latin` + `latin-ext`) and `Noto Sans Devanagari` fonts.
  - Automatic versioned Service Worker precaching and web app manifest for Chrome's **Add to Home screen / Install app**.
  - Import your own custom vocabulary JSON, export progress backups, or reset progress from Settings.

## Example Sentences & Attribution

- **197 of 200** example sentences are sourced from the open **[Tatoeba](https://tatoeba.org)** corpus (**CC BY 2.0 FR**), prioritizing self-declared native Hindi speakers (`skill=5` in `user_languages.csv`):
  - **151** native Hindi speakers
  - **44** fluent Hindi contributors
  - **2** other approved community contributors
- **3 words** absent from Tatoeba (`तबीयत`, `स्वस्थ`, `तीखा`) are explicitly labeled as **Fallback example** sentences.
- Transliterations for Tatoeba sentences are auto-generated from the original Devanagari text. Every sentence links directly to its source Tatoeba page and credits its contributor.

## Development

```bash
npm install
npm run dev       # local dev server
npm test          # unit tests (tsx + node:test)
npm run lint      # oxlint
npm run build     # TypeScript check + Vite build + SW precache injection
```
