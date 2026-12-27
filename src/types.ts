export type PartOfSpeech = 'noun' | 'verb' | 'adjective';

export interface HindiWord {
  id: number;
  category_index: number;
  part_of_speech: PartOfSpeech;
  devanagari: string;
  transliteration: string;
  english: string;
}

export interface WordDataset {
  title: string;
  counts?: {
    total?: number;
    nouns?: number;
    verbs?: number;
    adjectives?: number;
  };
  words: HindiWord[];
}

export type AppView = 'quiz' | 'flashcards' | 'typing' | 'words';

export type ThemePreference = 'system' | 'light' | 'dark';

export type QuizDirection = 'hi-to-en' | 'en-to-hi' | 'hi-to-tr' | 'mixed';

export type TypingDirection = 'hi-to-en' | 'hi-to-tr' | 'en-to-hi-script' | 'en-to-tr';

export type CategoryFilter = 'all' | 'noun' | 'verb' | 'adjective' | 'review';

export type QuizLength = 10 | 20 | 30 | 0; // 0 = all matching words

export interface WordProgress {
  /** Leitner box 0 (new) through 4 (mastered). */
  box: number;
  correct: number;
  incorrect: number;
  streak: number;
  lastReviewedAt: number;
  nextReviewAt: number;
}

export interface StudyStats {
  totalAnswered: number;
  totalCorrect: number;
  currentStreak: number;
  bestStreak: number;
  todayDate: string; // YYYY-MM-DD in local time
  todayReviewed: number;
}

export interface AppSettings {
  theme: ThemePreference;
  showTransliteration: boolean;
  quizDirection: QuizDirection;
  typingDirection: TypingDirection;
  quizLength: QuizLength;
  categoryFilter: CategoryFilter;
  dailyGoal: number;
  hoverToPlay: boolean;
}

export interface SavedSessionSummary {
  answered: number;
  correct: number;
  missedIds: number[];
}

export interface SavedQuizSession {
  questions: Array<{
    wordId: number;
    direction: 'hi-to-en' | 'en-to-hi' | 'hi-to-tr';
    choiceIds: number[];
  }>;
  index: number;
  selectedId: number | null;
  answered: boolean;
  correct: boolean;
  summary: SavedSessionSummary;
}

export interface SavedQueueSession {
  wordIds: number[];
  index: number;
  summary: SavedSessionSummary;
}

export interface ActiveSessions {
  quiz?: SavedQuizSession | null;
  flashcards?: SavedQueueSession | null;
  typing?: SavedQueueSession | null;
}

export interface StoredState {
  progress: Record<number, WordProgress>;
  stats: StudyStats;
  settings: AppSettings;
  customDataset: WordDataset | null;
  recentWordIds?: number[];
  consecutiveWrong?: number;
  activeSessions?: ActiveSessions;
}

export interface QuizQuestion {
  word: HindiWord;
  direction: 'hi-to-en' | 'en-to-hi' | 'hi-to-tr';
  choices: HindiWord[];
}

export interface TypingCheckResult {
  correct: boolean;
  exactMatch: boolean;
  normalizedExpected: string[];
  feedback: string;
  /** Helpful note when user gets close on Devanagari script (e.g. missing nukta or matra). */
  scriptHint?: string;
}
