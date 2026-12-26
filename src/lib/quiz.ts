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

export function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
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

/**
 * Prioritize words that are due/incorrect first, then unseen words, then mastered words.
 */
export function buildStudyQueue(
  words: HindiWord[],
  progressMap: Record<number, WordProgress>,
  limit: QuizLength,
): HindiWord[] {
  const now = Date.now();
  const struggling: HindiWord[] = [];
  const unseen: HindiWord[] = [];
  const due: HindiWord[] = [];
  const mastered: HindiWord[] = [];

  for (const word of words) {
    const p = progressMap[word.id];
    if (!p || (p.correct === 0 && p.incorrect === 0)) {
      unseen.push(word);
    } else if (p.box <= 1 || p.incorrect > p.correct) {
      struggling.push(word);
    } else if (p.nextReviewAt <= now) {
      due.push(word);
    } else {
      mastered.push(word);
    }
  }

  const ordered = [
    ...shuffle(struggling),
    ...shuffle(unseen),
    ...shuffle(due),
    ...shuffle(mastered),
  ];

  if (limit === 0 || limit >= ordered.length) return ordered;
  return ordered.slice(0, limit);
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
