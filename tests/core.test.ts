import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { SENTENCE_GLOSSARY } from '../src/data/sentence_glossary';
import { EXAMPLE_SENTENCES } from '../src/data/sentences';
import {
  applyReviewResult,
  buildQuizQuestions,
  buildStudyQueue,
  getMasteryLabel,
} from '../src/lib/quiz';
import { compareSpokenHindi } from '../src/lib/speech';
import { sanitizeActiveSessions, validateWordDataset } from '../src/lib/storage';
import {
  checkTypingAnswer,
  normalizeDevanagari,
  splitDevanagariAksharas,
} from '../src/lib/typing';
import type { HindiWord, WordDataset } from '../src/types';

const rawJson = JSON.parse(
  fs.readFileSync(new URL('../src/data/hindi_200_words.json', import.meta.url), 'utf8'),
) as unknown;

const validation = validateWordDataset(rawJson);
assert.ok(validation.ok, 'Bundled hindi_200_words.json must be valid');
const dataset: WordDataset = validation.dataset;

describe('Bundled Hindi dataset & example sentences', () => {
  it('contains all 200 words with expected part-of-speech counts', () => {
    assert.equal(dataset.words.length, 200);
    assert.equal(dataset.counts?.nouns, 75);
    assert.equal(dataset.counts?.verbs, 65);
    assert.equal(dataset.counts?.adjectives, 60);
  });

  it('has a non-empty example sentence and attribution for every single word id (1–200)', () => {
    let tatoebaCount = 0;
    let nativeCount = 0;
    for (const word of dataset.words) {
      const sentence = EXAMPLE_SENTENCES[word.id];
      assert.ok(sentence, `Missing sentence for id=${word.id} (${word.english})`);
      assert.ok(sentence.devanagari.length > 0, `Empty Devanagari sentence for id=${word.id}`);
      assert.ok(sentence.transliteration.length > 0, `Empty transliteration sentence for id=${word.id}`);
      assert.ok(sentence.english.length > 0, `Empty English sentence for id=${word.id}`);
      assert.ok(sentence.author.length > 0, `Missing author for id=${word.id}`);
      assert.ok(sentence.license.length > 0, `Missing license for id=${word.id}`);
      if (sentence.source === 'Tatoeba') {
        tatoebaCount += 1;
        assert.ok(sentence.url?.startsWith('https://tatoeba.org/'), `Missing Tatoeba URL for id=${word.id}`);
      }
      if (sentence.tier === 'native') nativeCount += 1;
    }
    assert.ok(tatoebaCount >= 195, `Expected at least 195 Tatoeba sentences, got ${tatoebaCount}`);
    assert.ok(nativeCount >= 150, `Expected at least 150 native sentences, got ${nativeCount}`);
  });

  it('has bundled Hindi MP3 audio files for every word and sentence (400 clips)', () => {
    for (const word of dataset.words) {
      const wordMp3 = new URL(`../public/audio/words/${word.id}.mp3`, import.meta.url);
      const sentMp3 = new URL(`../public/audio/sentences/${word.id}.mp3`, import.meta.url);
      assert.ok(fs.statSync(wordMp3).size > 500, `Missing/empty word audio for id=${word.id}`);
      assert.ok(fs.statSync(sentMp3).size > 500, `Missing/empty sentence audio for id=${word.id}`);
    }
  });

  it('covers 100% of Hindi tokens across all 200 sentences with definitions and glossary MP3s', () => {
    const coreSet = new Set(dataset.words.map((w) => w.devanagari.normalize('NFC')));
    const missing: string[] = [];
    for (const word of dataset.words) {
      const sentence = EXAMPLE_SENTENCES[word.id]!;
      const tokens = sentence.devanagari.match(/[\u0900-\u0963\u0966-\u097F]+/g) ?? [];
      for (const tok of tokens) {
        const clean = tok.normalize('NFC');
        if (coreSet.has(clean)) continue;
        const entry = SENTENCE_GLOSSARY[clean];
        if (!entry) {
          missing.push(`${clean} (in #${word.id})`);
          continue;
        }
        assert.ok(entry.en.length > 0, `Empty definition for glossary token ${clean}`);
        assert.ok(entry.audioId, `Missing audioId for glossary token ${clean}`);
        const mp3 = new URL(`../public/audio/glossary/${entry.audioId}.mp3`, import.meta.url);
        assert.ok(fs.statSync(mp3).size > 400, `Missing/empty glossary MP3 for ${clean} (#${entry.audioId})`);
      }
    }
    assert.deepEqual(missing, [], `Missing glossary definitions for: ${missing.join(', ')}`);
  });
});

describe('Typing & Devanagari script checker', () => {
  const manWord: HindiWord = dataset.words[0]!; // आदमी | ādmī | man / person
  const verbWord = dataset.words.find((w) => w.id === 76)!; // होना | honā | to be / happen
  const kharabWord = dataset.words.find((w) => w.id === 200)!; // ख़राब | kharāb | bad / broken / spoiled

  it('accepts slash-separated English synonyms and verbs without leading "to "', () => {
    assert.equal(checkTypingAnswer(manWord, 'hi-to-en', 'man').correct, true);
    assert.equal(checkTypingAnswer(manWord, 'hi-to-en', 'person').correct, true);
    assert.equal(checkTypingAnswer(verbWord, 'hi-to-en', 'be').correct, true);
    assert.equal(checkTypingAnswer(verbWord, 'hi-to-en', 'to happen').correct, true);
    assert.equal(checkTypingAnswer(manWord, 'hi-to-en', 'water').correct, false);
  });

  it('accepts transliteration with or without diacritics', () => {
    assert.equal(checkTypingAnswer(manWord, 'hi-to-tr', 'ādmī').correct, true);
    assert.equal(checkTypingAnswer(manWord, 'hi-to-tr', 'admi').correct, true);
    assert.equal(checkTypingAnswer(manWord, 'en-to-tr', 'ADMI').correct, true);
    assert.equal(checkTypingAnswer(manWord, 'hi-to-tr', 'ghar').correct, false);
  });

  it('validates Devanagari script exactly and gives helpful nukta hints', () => {
    const exact = checkTypingAnswer(kharabWord, 'en-to-hi-script', 'ख़राब');
    assert.equal(exact.correct, true);
    assert.equal(exact.exactMatch, true);

    const noNukta = checkTypingAnswer(kharabWord, 'en-to-hi-script', normalizeDevanagari('ख़राब', true));
    assert.equal(noNukta.correct, true);
    assert.equal(noNukta.exactMatch, false);
    assert.ok(noNukta.scriptHint?.includes('nukta'));

    const wrongScript = checkTypingAnswer(manWord, 'en-to-hi-script', 'admi');
    assert.equal(wrongScript.correct, false);
    assert.ok(wrongScript.scriptHint?.includes('keyboard'));
  });

  it('splits Devanagari words into akshara grapheme clusters', () => {
    const parts = splitDevanagariAksharas('किताब');
    assert.deepEqual(parts, ['कि', 'ता', 'ब']);
  });
});

describe('Quiz generator & Leitner spaced repetition', () => {
  it('generates 4 unique choices preferring same part of speech', () => {
    const sampleNouns = dataset.words.filter((w) => w.part_of_speech === 'noun').slice(0, 5);
    const questions = buildQuizQuestions(dataset.words, sampleNouns, 'hi-to-en');
    assert.equal(questions.length, 5);
    for (const q of questions) {
      assert.equal(q.choices.length, 4);
      const uniqueIds = new Set(q.choices.map((c) => c.id));
      assert.equal(uniqueIds.size, 4);
      assert.ok(uniqueIds.has(q.word.id));
      assert.ok(q.choices.every((c) => c.part_of_speech === 'noun'));
    }
  });

  it('supports hi-to-tr script reading and mixed directions', () => {
    const sample = dataset.words.slice(0, 6);
    const scriptQs = buildQuizQuestions(dataset.words, sample, 'hi-to-tr');
    assert.ok(scriptQs.every((q) => q.direction === 'hi-to-tr'));
  });

  it('advances Leitner boxes on correct answers and prioritizes missed words statistically', () => {
    const now = 1_700_000_000_000;
    let map = {};
    map = applyReviewResult(map, 1, true, now);
    map = applyReviewResult(map, 1, true, now);
    map = applyReviewResult(map, 1, true, now);
    assert.equal(getMasteryLabel(map[1]), 'Mastered');

    map = applyReviewResult(map, 2, false, now);
    assert.equal(getMasteryLabel(map[2]), 'Learning');

    // Run 400 draws with a deterministic PRNG: struggling word (id=2) should lead far more often than mastered (id=1)
    let seed = 42;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    let strugglingFirst = 0;
    let masteredFirst = 0;
    const sample = dataset.words.slice(0, 5);
    for (let i = 0; i < 400; i += 1) {
      const queue = buildStudyQueue(sample, map, 0, { rng, now });
      assert.equal(queue.length, sample.length);
      assert.equal(new Set(queue.map((w) => w.id)).size, sample.length, 'No duplicate words inside a session');
      if (queue[0]?.id === 2) strugglingFirst += 1;
      if (queue[0]?.id === 1) masteredFirst += 1;
    }
    assert.ok(strugglingFirst > masteredFirst * 2, `Expected struggling (${strugglingFirst}) to lead well above mastered (${masteredFirst})`);
    // Ensure mastered words still occasionally appear first (organic mixing rather than hard bucket lock)
    assert.ok(masteredFirst > 0, 'Expected mastered word to mix into the front occasionally');
  });

  it('respects recent-history cooldown and triggers confidence boost after 3 misses', () => {
    const now = 1_700_000_000_000;
    let map = {};
    map = applyReviewResult(map, 1, true, now);
    map = applyReviewResult(map, 1, true, now);
    map = applyReviewResult(map, 1, true, now); // box 3 (easy/mastered)
    map = applyReviewResult(map, 2, false, now); // box 1 (struggling)

    const sample = dataset.words.slice(0, 6);
    // Cooldown keeps words 2 and 3 out of the opening slots of a 3-word session
    const cooled = buildStudyQueue(sample, map, 10, {
      recentWordIds: [2, 3],
      cooldownSize: 2,
      now,
      rng: () => 0.1,
    });
    assert.ok(!cooled.slice(0, 4).some((w) => w.id === 2 || w.id === 3));

    // After 3 consecutive misses, queue opens with easy/mastered word id=1
    const boosted = buildStudyQueue(sample, map, 10, {
      consecutiveWrong: 3,
      now,
      rng: () => 0,
    });
    assert.equal(boosted[0]?.id, 1, 'Expected confidence boost word (box >= 3) at index 0');
  });
});

describe('Speech comparison helper', () => {
  it('matches spoken Hindi transcript with nukta tolerance', () => {
    const match = compareSpokenHindi(['खराब'], 'ख़राब');
    assert.equal(match.matched, true);

    const miss = compareSpokenHindi(['पानी'], 'किताब');
    assert.equal(miss.matched, false);
  });

  it('does not falsely match empty or punctuation-only transcripts', () => {
    const empty = compareSpokenHindi(['', '।  '], 'किताब');
    assert.equal(empty.matched, false);
  });
});

describe('Custom JSON validator', () => {
  it('rejects malformed or too-small payloads cleanly', () => {
    assert.equal(validateWordDataset({ words: [] }).ok, false);
    assert.equal(validateWordDataset('not-json').ok, false);
  });
});

describe('Active session persistence sanitizer', () => {
  it('keeps valid mid-session Quiz/Flashcard/Typing snapshots and discards unstarted, finished, or corrupt ones', () => {
    const cleaned = sanitizeActiveSessions({
      quiz: {
        questions: [
          { wordId: 1, direction: 'hi-to-en', choiceIds: [1, 2, 3, 4] },
          { wordId: 2, direction: 'en-to-hi', choiceIds: [1, 2, 3, 4] },
        ],
        index: 1,
        selectedId: null,
        answered: false,
        correct: false,
        summary: { answered: 1, correct: 1, missedIds: [] },
      },
      // Unstarted flashcard session should be ignored so reload gives a fresh draw
      flashcards: {
        wordIds: [1, 2, 3],
        index: 0,
        summary: { answered: 0, correct: 0, missedIds: [] },
      },
      // Completed typing session (index === length) should be ignored
      typing: {
        wordIds: [1, 2],
        index: 2,
        summary: { answered: 2, correct: 1, missedIds: [2] },
      },
    });
    assert.ok(cleaned.quiz);
    assert.equal(cleaned.quiz.index, 1);
    assert.equal(cleaned.flashcards, null);
    assert.equal(cleaned.typing, null);

    // Corrupt payloads never throw
    assert.deepEqual(sanitizeActiveSessions(null), {});
    assert.deepEqual(sanitizeActiveSessions([]), {});
    const badQuiz = sanitizeActiveSessions({
      quiz: {
        questions: [{ wordId: 1, direction: 'bad-dir', choiceIds: [1] }],
        index: 0,
        answered: true,
        summary: { answered: 1, correct: 99, missedIds: ['oops'] },
      },
    });
    assert.equal(badQuiz.quiz, null);

    // Summary clamps correct <= answered
    const clamped = sanitizeActiveSessions({
      flashcards: {
        wordIds: [1, 2, 3],
        index: 1,
        summary: { answered: 1, correct: 5, missedIds: [2] },
      },
    });
    assert.equal(clamped.flashcards?.summary.correct, 1);
  });
});
