import type {
  AppSettings,
  HindiWord,
  PartOfSpeech,
  StoredState,
  StudyStats,
  WordDataset,
  WordProgress,
} from '../types';

export const STATE_KEY = 'shabda-state-v1';
export const COLOR_SCHEME_KEY = 'shabda-color-scheme';

export function getLocalDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getDefaultSettings(): AppSettings {
  return {
    theme: 'system',
    showTransliteration: true,
    quizDirection: 'hi-to-en',
    typingDirection: 'hi-to-en',
    quizLength: 10,
    categoryFilter: 'all',
    dailyGoal: 20,
    hoverToPlay: true,
  };
}

export function getDefaultStats(): StudyStats {
  return {
    totalAnswered: 0,
    totalCorrect: 0,
    currentStreak: 0,
    bestStreak: 0,
    todayDate: getLocalDateKey(),
    todayReviewed: 0,
  };
}

export function getDefaultState(): StoredState {
  return {
    progress: {},
    stats: getDefaultStats(),
    settings: getDefaultSettings(),
    customDataset: null,
    recentWordIds: [],
    consecutiveWrong: 0,
  };
}

export function loadStoredState(): StoredState {
  const fallback = getDefaultState();
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return fallback;
    const rawParsed = JSON.parse(raw) as unknown;
    if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
      return fallback;
    }
    const parsed = rawParsed as Partial<StoredState>;
    const today = getLocalDateKey();
    const rawStats = {
      ...fallback.stats,
      ...(parsed.stats && typeof parsed.stats === 'object' && !Array.isArray(parsed.stats)
        ? parsed.stats
        : {}),
    };
    if (rawStats.todayDate !== today) {
      rawStats.todayDate = today;
      rawStats.todayReviewed = 0;
    }

    const mergedSettings = {
      ...fallback.settings,
      ...(parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)
        ? parsed.settings
        : {}),
    };
    const safeDailyGoal = Number.isFinite(mergedSettings.dailyGoal)
      ? Math.min(200, Math.max(5, Math.round(mergedSettings.dailyGoal)))
      : fallback.settings.dailyGoal;
    const validQuizLengths: readonly AppSettings['quizLength'][] = [10, 20, 30, 0];
    const safeQuizLength: AppSettings['quizLength'] = validQuizLengths.includes(
      mergedSettings.quizLength,
    )
      ? mergedSettings.quizLength
      : fallback.settings.quizLength;
    const validQuizDirs: readonly AppSettings['quizDirection'][] = [
      'hi-to-en',
      'en-to-hi',
      'hi-to-tr',
      'mixed',
    ];
    const validTypingDirs: readonly AppSettings['typingDirection'][] = [
      'hi-to-en',
      'hi-to-tr',
      'en-to-hi-script',
      'en-to-tr',
    ];
    const validCategories: readonly AppSettings['categoryFilter'][] = [
      'all',
      'noun',
      'verb',
      'adjective',
      'review',
    ];

    const themePref = readStoredTheme();
    return {
      progress:
        parsed.progress && typeof parsed.progress === 'object' && !Array.isArray(parsed.progress)
          ? parsed.progress
          : {},
      stats: rawStats,
      settings: {
        ...mergedSettings,
        showTransliteration:
          typeof mergedSettings.showTransliteration === 'boolean'
            ? mergedSettings.showTransliteration
            : fallback.settings.showTransliteration,
        hoverToPlay:
          typeof mergedSettings.hoverToPlay === 'boolean'
            ? mergedSettings.hoverToPlay
            : fallback.settings.hoverToPlay,
        quizDirection: validQuizDirs.includes(mergedSettings.quizDirection)
          ? mergedSettings.quizDirection
          : fallback.settings.quizDirection,
        typingDirection: validTypingDirs.includes(mergedSettings.typingDirection)
          ? mergedSettings.typingDirection
          : fallback.settings.typingDirection,
        categoryFilter: validCategories.includes(mergedSettings.categoryFilter)
          ? mergedSettings.categoryFilter
          : fallback.settings.categoryFilter,
        dailyGoal: safeDailyGoal,
        quizLength: safeQuizLength,
        theme: themePref,
      },
      customDataset:
        parsed.customDataset && validateWordDataset(parsed.customDataset).ok
          ? parsed.customDataset
          : null,
      recentWordIds: Array.isArray(parsed.recentWordIds)
        ? parsed.recentWordIds
            .filter((id): id is number => typeof id === 'number' && Number.isFinite(id))
            .slice(-50)
        : [],
      consecutiveWrong:
        typeof parsed.consecutiveWrong === 'number' && Number.isFinite(parsed.consecutiveWrong)
          ? Math.max(0, Math.round(parsed.consecutiveWrong))
          : 0,
    };
  } catch {
    return fallback;
  }
}

export function saveStoredState(state: StoredState): void {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private browsing errors cleanly
  }
}

export function readStoredTheme(): AppSettings['theme'] {
  try {
    const raw = localStorage.getItem(COLOR_SCHEME_KEY);
    if (raw === 'light' || raw === 'dark') return raw;
  } catch {
    // Ignore
  }
  return 'system';
}

export function applyThemePreference(theme: AppSettings['theme']): void {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (theme === 'system') {
    if (meta) meta.setAttribute('content', 'light dark');
    try {
      localStorage.removeItem(COLOR_SCHEME_KEY);
    } catch {
      // Ignore
    }
  } else {
    if (meta) meta.setAttribute('content', theme);
    try {
      localStorage.setItem(COLOR_SCHEME_KEY, theme);
    } catch {
      // Ignore
    }
  }
}

export function isValidPartOfSpeech(value: unknown): value is PartOfSpeech {
  return value === 'noun' || value === 'verb' || value === 'adjective';
}

export function validateWordDataset(
  input: unknown,
): { ok: true; dataset: WordDataset } | { ok: false; error: string } {
  const rawWords = Array.isArray(input)
    ? input
    : input && typeof input === 'object' && Array.isArray((input as { words?: unknown }).words)
      ? (input as { words: unknown[] }).words
      : null;

  if (!rawWords || rawWords.length < 4) {
    return {
      ok: false,
      error: 'Expected a JSON array of words (or an object with a "words" array) containing at least 4 entries.',
    };
  }

  const normalized: HindiWord[] = [];
  for (let i = 0; i < rawWords.length; i += 1) {
    const item = rawWords[i];
    if (!item || typeof item !== 'object') {
      return { ok: false, error: `Entry #${i + 1} is not a valid object.` };
    }
    const obj = item as Record<string, unknown>;
    const devanagari = typeof obj.devanagari === 'string' ? obj.devanagari.trim() : '';
    const transliteration =
      typeof obj.transliteration === 'string' ? obj.transliteration.trim() : '';
    const english = typeof obj.english === 'string' ? obj.english.trim() : '';
    if (!devanagari || !english) {
      return {
        ok: false,
        error: `Entry #${i + 1} must include non-empty "devanagari" and "english" fields.`,
      };
    }
    const partOfSpeech: PartOfSpeech = isValidPartOfSpeech(obj.part_of_speech)
      ? obj.part_of_speech
      : 'noun';
    const id = typeof obj.id === 'number' && Number.isFinite(obj.id) ? obj.id : i + 1;
    const categoryIndex =
      typeof obj.category_index === 'number' && Number.isFinite(obj.category_index)
        ? obj.category_index
        : i + 1;
    normalized.push({
      id,
      category_index: categoryIndex,
      part_of_speech: partOfSpeech,
      devanagari,
      transliteration,
      english,
    });
  }

  const title =
    input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    typeof (input as { title?: unknown }).title === 'string'
      ? (input as { title: string }).title.trim() || 'Custom Hindi Vocabulary'
      : 'Custom Hindi Vocabulary';

  return {
    ok: true,
    dataset: {
      title,
      counts: {
        total: normalized.length,
        nouns: normalized.filter((w) => w.part_of_speech === 'noun').length,
        verbs: normalized.filter((w) => w.part_of_speech === 'verb').length,
        adjectives: normalized.filter((w) => w.part_of_speech === 'adjective').length,
      },
      words: normalized,
    },
  };
}

export function getWordProgress(
  progressMap: Record<number, WordProgress>,
  wordId: number,
): WordProgress {
  return (
    progressMap[wordId] ?? {
      box: 0,
      correct: 0,
      incorrect: 0,
      streak: 0,
      lastReviewedAt: 0,
      nextReviewAt: 0,
    }
  );
}
