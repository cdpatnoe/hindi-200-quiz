import type { HindiWord, TypingCheckResult, TypingDirection } from '../types';

/**
 * Strip Latin combining diacritical marks (e.g. ā -> a, ṛ -> r, mā̃ -> ma)
 * so English-keyboard learners can type transliteration naturally.
 */
export function normalizeTransliteration(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize English answers: lowercase, drop parenthetical notes & punctuation,
 * collapse whitespace.
 */
export function normalizeEnglish(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize Devanagari text using NFC and strip zero-width joiners/spaces.
 * Optionally strips nukta (U+093C) to detect near-misses like खराब vs ख़राब.
 */
export function normalizeDevanagari(value: string, stripNukta = false): string {
  const nfc = value
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!stripNukta) return nfc;
  return nfc
    .normalize('NFD')
    .replace(/\u093C/g, '')
    .normalize('NFC');
}

/**
 * Expand slash-separated English meanings (e.g. "to be / happen") into accepted answers,
 * also allowing verb answers without a leading "to ".
 */
export function getAcceptedEnglishAnswers(word: HindiWord): string[] {
  const variants = new Set<string>();
  const parts = word.english.split('/').map((part) => normalizeEnglish(part));

  for (const part of parts) {
    if (!part) continue;
    variants.add(part);
    if (part.startsWith('to ') && part.length > 3) {
      variants.add(part.slice(3).trim());
    } else if (word.part_of_speech === 'verb') {
      variants.add(`to ${part}`);
    }
  }

  const full = normalizeEnglish(word.english);
  if (full) variants.add(full);
  return [...variants];
}

export function getAcceptedTransliterations(word: HindiWord): string[] {
  const variants = new Set<string>();
  const parts = word.transliteration.split('/').map((part) => normalizeTransliteration(part));
  for (const part of parts) {
    if (!part) continue;
    variants.add(part);
  }
  const full = normalizeTransliteration(word.transliteration);
  if (full) variants.add(full);
  return [...variants];
}

export function getAcceptedDevanagari(word: HindiWord): string[] {
  const variants = new Set<string>();
  const parts = word.devanagari.split('/').map((part) => normalizeDevanagari(part));
  for (const part of parts) {
    if (!part) continue;
    variants.add(part);
  }
  return [...variants];
}

export function checkTypingAnswer(
  word: HindiWord,
  direction: TypingDirection,
  rawInput: string,
): TypingCheckResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      correct: false,
      exactMatch: false,
      normalizedExpected:
        direction === 'en-to-hi-script'
          ? [word.devanagari]
          : direction === 'hi-to-en'
            ? [word.english]
            : [word.transliteration],
      feedback: 'Type an answer before checking.',
    };
  }

  if (direction === 'hi-to-en') {
    const normalizedInput = normalizeEnglish(trimmed);
    const accepted = getAcceptedEnglishAnswers(word);
    const isMatch = accepted.includes(normalizedInput);
    const exactMatch =
      trimmed.toLowerCase() === word.english.toLowerCase() ||
      word.english
        .split('/')
        .map((p) => p.trim().toLowerCase())
        .includes(trimmed.toLowerCase());

    return {
      correct: isMatch,
      exactMatch,
      normalizedExpected: [word.english],
      feedback: isMatch
        ? exactMatch
          ? 'Exact match!'
          : `Accepted! Full meaning: ${word.english}.`
        : `Not quite. The answer is "${word.english}".`,
    };
  }

  if (direction === 'en-to-hi-script') {
    const normalizedInput = normalizeDevanagari(trimmed);
    const accepted = getAcceptedDevanagari(word);
    if (accepted.includes(normalizedInput)) {
      return {
        correct: true,
        exactMatch: true,
        normalizedExpected: [word.devanagari],
        feedback: 'Exact Devanagari match!',
      };
    }

    const inputNoNukta = normalizeDevanagari(trimmed, true);
    const acceptedNoNukta = accepted.map((item) => normalizeDevanagari(item, true));
    if (acceptedNoNukta.includes(inputNoNukta)) {
      return {
        correct: true,
        exactMatch: false,
        normalizedExpected: [word.devanagari],
        feedback: `Accepted! Note the nukta dot in ${word.devanagari}.`,
        scriptHint: 'Check for the nukta dot (़) under consonants like ख़, ज़, फ़, or ड़.',
      };
    }

    return {
      correct: false,
      exactMatch: false,
      normalizedExpected: [word.devanagari],
      feedback: `Not quite. In Devanagari it is ${word.devanagari} (${word.transliteration}).`,
      scriptHint:
        !trimmed.match(/[\u0900-\u097F]/)
          ? 'Switch to a Hindi (Devanagari) keyboard to type in script, or use the character chips below.'
          : undefined,
    };
  }

  // hi-to-tr or en-to-tr (transliteration)
  const normalizedInput = normalizeTransliteration(trimmed);
  const accepted = getAcceptedTransliterations(word);
  const isMatch = accepted.includes(normalizedInput);
  const exactMatch =
    trimmed.normalize('NFC').toLowerCase() === word.transliteration.normalize('NFC').toLowerCase();

  return {
    correct: isMatch,
    exactMatch,
    normalizedExpected: [word.transliteration],
    feedback: isMatch
      ? exactMatch
        ? 'Exact transliteration!'
        : `Accepted! Standard spelling: ${word.transliteration}.`
      : `Not quite. The transliteration is "${word.transliteration}".`,
  };
}

/**
 * Split a Devanagari word into visible grapheme clusters (aksharas) for optional
 * step-by-step script practice tiles without leaking answer order.
 */
export function splitDevanagariAksharas(word: string): string[] {
  const clean = normalizeDevanagari(word);
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter('hi', { granularity: 'grapheme' });
    return [...segmenter.segment(clean)].map((part) => part.segment).filter(Boolean);
  }
  return [...clean];
}
