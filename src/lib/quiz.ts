import type {
  CategoryFilter,
  HindiWord,
  QuizDirection,
  QuizLength,
  QuizQuestion,
  WordProgress,
} from '../types';
import { getLocalDateKey, getWordProgress } from './storage';

// Leitner review intervals in hours: Box 0 (now), Box 1 (12h), Box 2 (2d), Box 3 (5d), Box 4 (14d)
const BOX_INTERVAL_HOURS = [0, 12, 48, 120, 336] as const;

// Roulette-wheel base weights inspired by VocabTester, tuned for Leitner boxes 0–4:
// Box 0 (new): 8, Box 1 (struggling): 12, Box 2 (learning): 5, Box 3 (mastered): 2, Box 4 (solid): 1
const BOX_BASE_WEIGHTS = [8, 12, 5, 2, 1] as const;
export const DEFAULT_COOLDOWN_SIZE = 8;
export const CONFIDENCE_BOOST_THRESHOLD = 3;

function secureRandom(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 0x1_0000_0000;
  }
  return Math.random();
}

export function shuffle<T>(items: T[], rng: () => number = secureRandom): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function getWordSelectionWeight(
  progress: WordProgress | undefined,
  now = Date.now(),
): number {
  if (!progress || (progress.correct === 0 && progress.incorrect === 0)) {
    return BOX_BASE_WEIGHTS[0];
  }
  const box = Math.min(4, Math.max(0, Math.round(progress.box)));
  let weight: number = BOX_BASE_WEIGHTS[box];
  if (progress.nextReviewAt <= now) {
    weight *= 1.5;
  }
  if (progress.incorrect > progress.correct) {
    weight += Math.min(4, progress.incorrect - progress.correct);
  }
  return Math.max(1, weight);
}

export function pushRecentWordId(
  history: number[],
  wordId: number,
  maxSize = DEFAULT_COOLDOWN_SIZE,
): number[] {
  if (maxSize <= 0) return [];
  const next = history.filter((id) => id !== wordId);
  next.push(wordId);
  if (next.length > maxSize) {
    return next.slice(next.length - maxSize);
  }
  return next;
}

function drawWeightedOne<T>(
  items: T[],
  getWeight: (item: T) => number,
  rng: () => number,
): number {
  const weights = items.map((item) => Math.max(0, getWeight(item)));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  if (totalWeight <= 0) {
    return Math.floor(rng() * items.length);
  }
  let threshold = rng() * totalWeight;
  for (let i = 0; i < items.length; i += 1) {
    threshold -= weights[i];
    if (threshold <= 0) {
      return i;
    }
  }
  return items.length - 1;
}

export function getMasteryLabel(progress: WordProgress | undefined): 'New' | 'Learning' | 'Mastered' {
  if (!progress || (progress.correct === 0 && progress.incorrect === 0)) return 'New';
  if (progress.box >= 3) return 'Mastered';
  return 'Learning';
}

export function isDueForReview(progress: WordProgress | undefined, now = Date.now()): boolean {
  if (!progress || (progress.correct === 0 && progress.incorrect === 0)) return false;
  return progress.box <= 2 || progress.nextReviewAt <= now;
}

export function filterWordsByCategory(
  words: HindiWord[],
  filter: CategoryFilter,
  progressMap: Record<number, WordProgress>,
): HindiWord[] {
  if (filter === 'all') return words;
  if (filter === 'review') {
    const due = words.filter((w) => isDueForReview(progressMap[w.id]));
    return due.length > 0
      ? due
      : words.filter((w) => getMasteryLabel(progressMap[w.id]) !== 'Mastered');
  }
  return words.filter((w) => w.part_of_speech === filter);
}

export interface StudyQueueOptions {
  recentWordIds?: number[];
  cooldownSize?: number;
  consecutiveWrong?: number;
  now?: number;
  rng?: () => number;
}

/**
 * Pick an easier/mastered word (box >= 3) to rebuild confidence after repeated misses.
 */
export function pickConfidenceWord(
  candidates: HindiWord[],
  progressMap: Record<number, WordProgress>,
  rng: () => number = secureRandom,
): HindiWord | null {
  if (candidates.length === 0) return null;
  const easy = candidates.filter((w) => (progressMap[w.id]?.box ?? 0) >= 3);
  if (easy.length > 0) {
    return easy[Math.floor(rng() * easy.length)] ?? null;
  }
  const learning = candidates.filter((w) => (progressMap[w.id]?.box ?? 0) === 2);
  if (learning.length > 0) {
    return learning[Math.floor(rng() * learning.length)] ?? null;
  }
  return null;
}

/**
 * Weighted random study queue (roulette wheel without replacement):
 * - Favors struggling/missed and overdue words while still mixing in new and mastered words
 * - Applies a recent-history cooldown so consecutive sessions avoid immediate repeats
 * - Optionally opens with a confidence-boost easy word if the learner missed 3+ in a row
 */
export function buildStudyQueue(
  words: HindiWord[],
  progressMap: Record<number, WordProgress>,
  limit: QuizLength,
  options: StudyQueueOptions = {},
): HindiWord[] {
  if (words.length === 0) return [];
  const rng = options.rng ?? secureRandom;
  const now = options.now ?? Date.now();
  const targetCount = limit === 0 || limit >= words.length ? words.length : limit;

  // Keep cooldown smaller than half the deck so pools never collapse
  const requestedCooldown = options.cooldownSize ?? DEFAULT_COOLDOWN_SIZE;
  const maxCooldown = Math.min(requestedCooldown, Math.floor(words.length / 2));
  const recentSet = new Set(
    maxCooldown > 0 ? (options.recentWordIds ?? []).slice(-maxCooldown) : [],
  );

  // Split into non-recent (preferred) and recent (drawn only after non-recent pool runs low)
  const freshPool = words.filter((w) => !recentSet.has(w.id));
  const cooldownPool = words.filter((w) => recentSet.has(w.id));
  const chosen: HindiWord[] = [];

  // Difficulty jitter: if learner is on a 3+ miss streak, lead with an easier word
  if ((options.consecutiveWrong ?? 0) >= CONFIDENCE_BOOST_THRESHOLD) {
    const boostPool = freshPool.length > 0 ? freshPool : words;
    const boost = pickConfidenceWord(boostPool, progressMap, rng);
    if (boost) {
      chosen.push(boost);
      const fi = freshPool.indexOf(boost);
      if (fi >= 0) freshPool.splice(fi, 1);
      const ci = cooldownPool.indexOf(boost);
      if (ci >= 0) cooldownPool.splice(ci, 1);
    }
  }

  while (chosen.length < targetCount && (freshPool.length > 0 || cooldownPool.length > 0)) {
    const activePool = freshPool.length > 0 ? freshPool : cooldownPool;
    const pickedIdx = drawWeightedOne(
      activePool,
      (w) => getWordSelectionWeight(progressMap[w.id], now),
      rng,
    );
    const [picked] = activePool.splice(pickedIdx, 1);
    if (picked) chosen.push(picked);
  }

  return chosen;
}

export function buildQuizQuestions(
  allWords: HindiWord[],
  sessionWords: HindiWord[],
  direction: QuizDirection,
): QuizQuestion[] {
  const mixedDirections: Array<'hi-to-en' | 'en-to-hi' | 'hi-to-tr'> = [
    'hi-to-en',
    'en-to-hi',
    'hi-to-tr',
  ];

  return sessionWords.map((word) => {
    const resolvedDirection: 'hi-to-en' | 'en-to-hi' | 'hi-to-tr' =
      direction === 'mixed'
        ? mixedDirections[Math.floor(Math.random() * mixedDirections.length)]
        : direction;

    const samePos = allWords.filter(
      (candidate) =>
        candidate.id !== word.id &&
        candidate.part_of_speech === word.part_of_speech &&
        candidate.english.toLowerCase() !== word.english.toLowerCase() &&
        candidate.devanagari !== word.devanagari,
    );
    const others = allWords.filter(
      (candidate) =>
        candidate.id !== word.id &&
        candidate.part_of_speech !== word.part_of_speech &&
        candidate.english.toLowerCase() !== word.english.toLowerCase() &&
        candidate.devanagari !== word.devanagari,
    );

    const distractorPool = [...shuffle(samePos), ...shuffle(others)];
    const distractors = distractorPool.slice(0, 3);
    const choices = shuffle([word, ...distractors]);

    return {
      word,
      direction: resolvedDirection,
      choices,
    };
  });
}

export function applyReviewResult(
  progressMap: Record<number, WordProgress>,
  wordId: number,
  isCorrect: boolean,
  now = Date.now(),
): Record<number, WordProgress> {
  const current = getWordProgress(progressMap, wordId);
  const nextBox = isCorrect ? Math.min(4, current.box + 1) : Math.max(0, current.box === 0 ? 0 : 1);
  const intervalMs = BOX_INTERVAL_HOURS[nextBox] * 60 * 60 * 1000;

  return {
    ...progressMap,
    [wordId]: {
      box: nextBox,
      correct: current.correct + (isCorrect ? 1 : 0),
      incorrect: current.incorrect + (isCorrect ? 0 : 1),
      streak: isCorrect ? current.streak + 1 : 0,
      lastReviewedAt: now,
      nextReviewAt: now + intervalMs,
    },
  };
}

export function updateStudyStats(
  stats: {
    totalAnswered: number;
    totalCorrect: number;
    currentStreak: number;
    bestStreak: number;
    todayDate: string;
    todayReviewed: number;
  },
  isCorrect: boolean,
) {
  const today = getLocalDateKey();
  const baseTodayReviewed = stats.todayDate === today ? stats.todayReviewed : 0;
  const nextStreak = isCorrect ? stats.currentStreak + 1 : 0;

  return {
    totalAnswered: stats.totalAnswered + 1,
    totalCorrect: stats.totalCorrect + (isCorrect ? 1 : 0),
    currentStreak: nextStreak,
    bestStreak: Math.max(stats.bestStreak, nextStreak),
    todayDate: today,
    todayReviewed: baseTodayReviewed + 1,
  };
}
