import defaultDatasetRaw from './data/hindi_200_words.json';
import { SENTENCE_GLOSSARY } from './data/sentence_glossary';
import { EXAMPLE_SENTENCES, type ExampleSentence } from './data/sentences';
import {
  applyReviewResult,
  buildQuizQuestions,
  buildStudyQueue,
  CONFIDENCE_BOOST_THRESHOLD,
  DEFAULT_COOLDOWN_SIZE,
  filterWordsByCategory,
  getMasteryLabel,
  isDueForReview,
  pickConfidenceWord,
  pushRecentWordId,
  shuffle,
  updateStudyStats,
} from './lib/quiz';
import {
  compareSpokenHindi,
  isRecognitionSupported,
  isSpeechSupported,
  listenHindiOnce,
  playAudioFile,
  preloadAudioUrls,
  speakHindiTts,
  stopListening,
  type SpokenComparison,
} from './lib/speech';
import {
  applyThemePreference,
  getDefaultState,
  getDefaultStats,
  getLocalDateKey,
  loadStoredState,
  saveStoredState,
  validateWordDataset,
} from './lib/storage';
import { checkTypingAnswer, normalizeDevanagari, splitDevanagariAksharas } from './lib/typing';
import type {
  ActiveSessions,
  AppSettings,
  AppView,
  CategoryFilter,
  HindiWord,
  PartOfSpeech,
  QuizDirection,
  QuizLength,
  QuizQuestion,
  StoredState,
  ThemePreference,
  TypingCheckResult,
  TypingDirection,
  WordDataset,
  WordProgress,
} from './types';

const defaultDataset = defaultDatasetRaw as WordDataset;

const VIEW_TITLES: Record<AppView, string> = {
  quiz: 'Quiz | Shabda — Hindi 200 Words',
  flashcards: 'Flashcards | Shabda — Hindi 200 Words',
  typing: 'Typing & Script Test | Shabda — Hindi 200 Words',
  words: 'Word Bank | Shabda — Hindi 200 Words',
};

interface SessionSummary {
  answered: number;
  correct: number;
  missed: HindiWord[];
}

export interface SentenceToken {
  text: string;
  clean: string;
  isWord: boolean;
  suffix: string;
}

export interface SelectedWordInfo {
  word: string;
  transliteration: string;
  english: string;
  partOfSpeech: string;
  note: string;
  audioUrl: string | null;
  coreWordId: number | null;
}

export function createShabdaApp() {
  const initial = loadStoredState();
  let wordPressTimer: number | null = null;
  let wordPressStart = { x: 0, y: 0 };
  let suppressWordClickUntil = 0;
  let activeWordEl: HTMLElement | null = null;
  let playingWordTimer: number | null = null;
  let playingWordEl: HTMLElement | null = null;
  let hoverWordTimer: number | null = null;
  let playingKind: 'word' | 'sentence' | '' = '';

  return {
    // Metadata
    appVersion: __APP_VERSION__,
    appCommit: __APP_COMMIT__,

    // Navigation & overlays
    view: 'quiz' as AppView,
    liveAnnouncement: '',
    statusToast: '',
    speechAvailable: false,
    recognitionAvailable: false,
    isListening: false,
    listeningTargetKey: '',
    lastSpokenTargetKey: '',
    spokenStatus: '' as '' | 'starting' | 'listening',
    spokenInterim: '',
    spokenStatusMessage: '',
    spokenFeedback: null as SpokenComparison | null,
    spokenError: '',
    audioError: '',
    audioErrorKey: '',
    audioCaching: false,
    audioCacheStatus: '',
    selectedWord: null as SelectedWordInfo | null,
    systemIsDark: false,
    installPromptEvent: null as Event | null,
    canInstallPwa: false,
    offlineReady: false,

    // Persistent data
    customDataset: initial.customDataset as WordDataset | null,
    progress: initial.progress as Record<number, WordProgress>,
    stats: initial.stats,
    settings: initial.settings as AppSettings,
    recentWordIds: (initial.recentWordIds ?? []) as number[],
    consecutiveWrong: (initial.consecutiveWrong ?? 0) as number,

    // Multiple Choice Quiz state
    quizQuestions: [] as QuizQuestion[],
    quizIndex: 0,
    quizSelectedId: null as number | null,
    quizAnswered: false,
    quizCorrect: false,
    quizSummary: null as SessionSummary | null,

    // Flashcard state
    flashQueue: [] as HindiWord[],
    flashIndex: 0,
    flashRevealed: false,
    flashSummary: null as SessionSummary | null,

    // Typing & Script Test state
    typingQueue: [] as HindiWord[],
    typingIndex: 0,
    typingInput: '',
    typingResult: null as TypingCheckResult | null,
    typingShowHint: false,
    typingShowTiles: false,
    typingTiles: [] as string[],
    typingSummary: null as SessionSummary | null,

    // Word Bank state
    searchQuery: '',
    wordBankPos: 'all' as 'all' | PartOfSpeech,
    wordBankMastery: 'all' as 'all' | 'new' | 'learning' | 'mastered',

    // Settings / JSON import feedback
    importMessage: '',
    importIsError: false,

    // Lifecycle
    init(this: ReturnType<typeof createShabdaApp>) {
      this.speechAvailable = isSpeechSupported();
      this.recognitionAvailable = isRecognitionSupported();

      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      this.systemIsDark = mq.matches;
      mq.addEventListener('change', (event) => {
        this.systemIsDark = event.matches;
      });

      // Keep theme synced across tabs
      window.addEventListener('storage', (event) => {
        if (event.key === 'shabda-color-scheme') {
          const next: ThemePreference =
            event.newValue === 'light' || event.newValue === 'dark'
              ? event.newValue
              : 'system';
          this.settings.theme = next;
        }
      });

      // Handle PWA install prompt (Android Chrome)
      window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        this.installPromptEvent = event;
        this.canInstallPwa = true;
      });

      window.addEventListener('appinstalled', () => {
        this.canInstallPwa = false;
        this.installPromptEvent = null;
        this.announce('Shabda installed to your home screen.');
      });

      // Keyboard shortcuts for desktop / Bluetooth keyboards
      window.addEventListener('keydown', (event) => {
        this.handleGlobalKeydown(event);
      });

      // Cancel pending long-press timers if user scrolls, switches apps, or blurs window
      const cancelPress = () => this.cancelWordPress();
      window.addEventListener('scroll', cancelPress, { passive: true });
      window.addEventListener('blur', cancelPress);
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.cancelWordPress();
      });

      // Backdrop light-dismiss:
      // - #word-modal uses closedby="closerequest" so releasing a long-press outside the modal never
      //   triggers native closedby="any" auto-dismiss; only a fresh pointerdown+click on the backdrop closes it.
      // - Other dialogs with closedby="any" keep the Safari fallback below.
      const dialogs = document.querySelectorAll('dialog.app-dialog');
      dialogs.forEach((node) => {
        if (!(node instanceof HTMLDialogElement)) return;
        const isOutsideDialog = (event: MouseEvent) => {
          const rect = node.getBoundingClientRect();
          return !(
            rect.top <= event.clientY &&
            event.clientY <= rect.top + rect.height &&
            rect.left <= event.clientX &&
            event.clientX <= rect.left + rect.width
          );
        };
        if (node.id === 'word-modal') {
          let pointerDownOnBackdrop = false;
          node.addEventListener('pointerdown', (event) => {
            pointerDownOnBackdrop = event.target === node && isOutsideDialog(event);
          });
          node.addEventListener('click', (event) => {
            const shouldClose =
              pointerDownOnBackdrop && event.target === node && isOutsideDialog(event);
            pointerDownOnBackdrop = false;
            if (shouldClose) node.close();
          });
          node.addEventListener('close', () => {
            pointerDownOnBackdrop = false;
          });
          return;
        }
        if (!('closedBy' in HTMLDialogElement.prototype)) {
          node.addEventListener('click', (event) => {
            if (event.target !== node) return;
            if (isOutsideDialog(event)) node.close();
          });
        }
      });

      // Track offline readiness
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then(() => {
            this.offlineReady = true;
          })
          .catch(() => {});
      }

      document.title = VIEW_TITLES[this.view];
      const restored = this.restoreSavedSessions(initial.activeSessions);
      if (!restored.quiz) this.startQuizSession();
      if (!restored.flashcards) this.startFlashSession();
      if (!restored.typing) this.startTypingSession();
      this.preloadActiveMedia();
    },

    // Computed helpers
    get activeDataset(): WordDataset {
      return this.customDataset ?? defaultDataset;
    },

    get words(): HindiWord[] {
      return this.activeDataset.words;
    },

    get filteredPool(): HindiWord[] {
      return filterWordsByCategory(this.words, this.settings.categoryFilter, this.progress);
    },

    get nounCount(): number {
      return this.words.filter((w) => w.part_of_speech === 'noun').length;
    },

    get verbCount(): number {
      return this.words.filter((w) => w.part_of_speech === 'verb').length;
    },

    get adjectiveCount(): number {
      return this.words.filter((w) => w.part_of_speech === 'adjective').length;
    },

    get masteredCount(): number {
      return this.words.filter((w) => getMasteryLabel(this.progress[w.id]) === 'Mastered').length;
    },

    get learningCount(): number {
      return this.words.filter((w) => getMasteryLabel(this.progress[w.id]) === 'Learning').length;
    },

    get dueCount(): number {
      return this.words.filter((w) => isDueForReview(this.progress[w.id])).length;
    },

    get todayReviewed(): number {
      return this.stats.todayDate === getLocalDateKey() ? this.stats.todayReviewed : 0;
    },

    get accuracyPercent(): number {
      if (this.stats.totalAnswered === 0) return 0;
      return Math.round((this.stats.totalCorrect / this.stats.totalAnswered) * 100);
    },

    get currentQuiz(): QuizQuestion | null {
      return this.quizQuestions[this.quizIndex] ?? null;
    },

    get currentFlash(): HindiWord | null {
      return this.flashQueue[this.flashIndex] ?? null;
    },

    get currentTyping(): HindiWord | null {
      return this.typingQueue[this.typingIndex] ?? null;
    },

    get filteredWordBank(): HindiWord[] {
      const q = this.searchQuery.trim().toLowerCase();
      return this.words.filter((word) => {
        if (this.wordBankPos !== 'all' && word.part_of_speech !== this.wordBankPos) return false;
        if (this.wordBankMastery !== 'all') {
          const label = getMasteryLabel(this.progress[word.id]).toLowerCase();
          if (label !== this.wordBankMastery) return false;
        }
        if (!q) return true;
        return (
          word.devanagari.toLowerCase().includes(q) ||
          word.transliteration.toLowerCase().includes(q) ||
          word.english.toLowerCase().includes(q)
        );
      });
    },

    get effectiveThemeLabel(): string {
      if (this.settings.theme === 'system') {
        return `System (${this.systemIsDark ? 'dark' : 'light'})`;
      }
      return this.settings.theme === 'dark' ? 'Dark' : 'Light';
    },

    get isCurrentlyDark(): boolean {
      if (this.settings.theme === 'dark') return true;
      if (this.settings.theme === 'light') return false;
      return this.systemIsDark;
    },

    // Persistence & feedback
    persist() {
      const hasQuizProgress =
        this.quizQuestions.length > 0 &&
        this.quizIndex < this.quizQuestions.length &&
        (this.quizIndex > 0 || (this.quizSummary?.answered ?? 0) > 0 || this.quizAnswered);
      const hasFlashProgress =
        this.flashQueue.length > 0 &&
        this.flashIndex < this.flashQueue.length &&
        (this.flashIndex > 0 || (this.flashSummary?.answered ?? 0) > 0);
      const hasTypingProgress =
        this.typingQueue.length > 0 &&
        this.typingIndex < this.typingQueue.length &&
        (this.typingIndex > 0 || (this.typingSummary?.answered ?? 0) > 0);

      const activeSessions: ActiveSessions = {
        quiz: hasQuizProgress
          ? {
              questions: this.quizQuestions.map((q) => ({
                wordId: q.word.id,
                direction: q.direction,
                choiceIds: q.choices.map((c) => c.id),
              })),
              index: this.quizIndex,
              selectedId: this.quizSelectedId,
              answered: this.quizAnswered,
              correct: this.quizCorrect,
              summary: {
                answered: this.quizSummary?.answered ?? 0,
                correct: this.quizSummary?.correct ?? 0,
                missedIds: (this.quizSummary?.missed ?? []).map((w) => w.id),
              },
            }
          : null,
        flashcards: hasFlashProgress
          ? {
              wordIds: this.flashQueue.map((w) => w.id),
              index: this.flashIndex,
              summary: {
                answered: this.flashSummary?.answered ?? 0,
                correct: this.flashSummary?.correct ?? 0,
                missedIds: (this.flashSummary?.missed ?? []).map((w) => w.id),
              },
            }
          : null,
        typing: hasTypingProgress
          ? {
              wordIds: this.typingQueue.map((w) => w.id),
              index: this.typingIndex,
              summary: {
                answered: this.typingSummary?.answered ?? 0,
                correct: this.typingSummary?.correct ?? 0,
                missedIds: (this.typingSummary?.missed ?? []).map((w) => w.id),
              },
            }
          : null,
      };

      const snapshot: StoredState = {
        progress: this.progress,
        stats: this.stats,
        settings: this.settings,
        customDataset: this.customDataset,
        recentWordIds: this.recentWordIds,
        consecutiveWrong: this.consecutiveWrong,
        activeSessions,
      };
      saveStoredState(snapshot);
    },

    restoreSavedSessions(saved: ActiveSessions | undefined): {
      quiz: boolean;
      flashcards: boolean;
      typing: boolean;
    } {
      const result = { quiz: false, flashcards: false, typing: false };
      if (!saved) return result;
      const byId = new Map<number, HindiWord>(this.words.map((w) => [w.id, w]));
      const resolveMissed = (ids: number[]) =>
        ids.map((id) => byId.get(id)).filter((w): w is HindiWord => Boolean(w));

      if (saved.quiz) {
        const questions: QuizQuestion[] = [];
        let valid = true;
        for (const q of saved.quiz.questions) {
          const word = byId.get(q.wordId);
          const uniqueChoiceIds = [...new Set(q.choiceIds)];
          const choices = uniqueChoiceIds
            .map((id) => byId.get(id))
            .filter((w): w is HindiWord => Boolean(w));
          if (!word || choices.length < 2) {
            valid = false;
            break;
          }
          questions.push({ word, direction: q.direction, choices });
        }
        if (valid && saved.quiz.index >= 0 && saved.quiz.index < questions.length) {
          const currentQ = questions[saved.quiz.index];
          const validSelected =
            saved.quiz.selectedId !== null &&
            Boolean(currentQ?.choices.some((c) => c.id === saved.quiz?.selectedId));
          this.quizQuestions = questions;
          this.quizIndex = saved.quiz.index;
          this.quizSelectedId = validSelected ? saved.quiz.selectedId : null;
          this.quizAnswered = validSelected ? saved.quiz.answered : false;
          this.quizCorrect = validSelected ? saved.quiz.correct : false;
          this.quizSummary = {
            answered: saved.quiz.summary.answered,
            correct: saved.quiz.summary.correct,
            missed: resolveMissed(saved.quiz.summary.missedIds),
          };
          result.quiz = true;
        }
      }

      if (saved.flashcards) {
        const queue = saved.flashcards.wordIds
          .map((id) => byId.get(id))
          .filter((w): w is HindiWord => Boolean(w));
        if (
          queue.length === saved.flashcards.wordIds.length &&
          saved.flashcards.index >= 0 &&
          saved.flashcards.index < queue.length
        ) {
          this.flashQueue = queue;
          this.flashIndex = saved.flashcards.index;
          this.flashRevealed = false;
          this.flashSummary = {
            answered: saved.flashcards.summary.answered,
            correct: saved.flashcards.summary.correct,
            missed: resolveMissed(saved.flashcards.summary.missedIds),
          };
          result.flashcards = true;
        }
      }

      if (saved.typing) {
        const queue = saved.typing.wordIds
          .map((id) => byId.get(id))
          .filter((w): w is HindiWord => Boolean(w));
        if (
          queue.length === saved.typing.wordIds.length &&
          saved.typing.index >= 0 &&
          saved.typing.index < queue.length
        ) {
          this.typingQueue = queue;
          this.typingIndex = saved.typing.index;
          this.typingInput = '';
          this.typingResult = null;
          this.typingShowHint = false;
          this.typingSummary = {
            answered: saved.typing.summary.answered,
            correct: saved.typing.summary.correct,
            missed: resolveMissed(saved.typing.summary.missedIds),
          };
          this.buildScriptTiles();
          result.typing = true;
        }
      }

      return result;
    },

    recordWordOutcome(wordId: number, isCorrect: boolean) {
      this.progress = applyReviewResult(this.progress, wordId, isCorrect);
      this.stats = updateStudyStats(this.stats, isCorrect);
      const maxCooldown = Math.max(
        0,
        Math.min(DEFAULT_COOLDOWN_SIZE, Math.floor(this.words.length / 2)),
      );
      this.recentWordIds = pushRecentWordId(this.recentWordIds, wordId, maxCooldown);
      this.consecutiveWrong = isCorrect ? 0 : this.consecutiveWrong + 1;
    },

    pickMidSessionConfidenceWord(usedIds: Set<number>): HindiWord | null {
      if (this.consecutiveWrong < CONFIDENCE_BOOST_THRESHOLD) return null;
      const pool = this.filteredPool.filter((w) => !usedIds.has(w.id));
      const boost = pickConfidenceWord(pool, this.progress);
      if (boost) {
        this.consecutiveWrong = 0;
      }
      return boost;
    },

    announce(message: string) {
      // Clear briefly so repeated identical messages still re-announce
      this.liveAnnouncement = '';
      window.setTimeout(() => {
        this.liveAnnouncement = message;
      }, 30);
    },

    switchView(next: AppView) {
      this.clearSpokenFeedback();
      this.view = next;
      document.title = VIEW_TITLES[next];
      this.preloadActiveMedia();
      window.scrollTo({ top: 0, behavior: 'auto' });
      const headingId = next === 'words' ? 'main-heading-words' : 'main-heading';
      window.setTimeout(() => {
        const heading = document.getElementById(headingId);
        if (heading instanceof HTMLElement) {
          heading.focus({ preventScroll: true });
        }
      }, 20);
    },

    setTheme(pref: ThemePreference) {
      this.settings.theme = pref;
      applyThemePreference(pref);
      this.persist();
      this.announce(`Theme set to ${this.effectiveThemeLabel}.`);
    },

    toggleQuickTheme() {
      // Two-state comfort toggle matching Modern Web Guidance:
      // target = opposite of rendered; remove stored override if it matches OS preference.
      const target: 'light' | 'dark' = this.isCurrentlyDark ? 'light' : 'dark';
      const systemScheme: 'light' | 'dark' = this.systemIsDark ? 'dark' : 'light';
      if (target === systemScheme) {
        this.setTheme('system');
      } else {
        this.setTheme(target);
      }
    },

    toggleTransliteration() {
      this.settings.showTransliteration = !this.settings.showTransliteration;
      this.persist();
      this.announce(
        this.settings.showTransliteration
          ? 'Transliteration shown.'
          : 'Transliteration hidden for script practice.',
      );
    },

    setCategoryFilter(filter: CategoryFilter) {
      this.settings.categoryFilter = filter;
      this.startQuizSession();
      this.startFlashSession();
      this.startTypingSession();
      this.persist();
      this.announce(`Word filter updated to ${this.categoryLabel(filter)}.`);
    },

    setQuizDirection(direction: QuizDirection) {
      this.settings.quizDirection = direction;
      this.startQuizSession();
      this.persist();
    },

    setTypingDirection(direction: TypingDirection) {
      this.settings.typingDirection = direction;
      this.startTypingSession();
      this.persist();
    },

    setQuizLength(length: QuizLength) {
      this.settings.quizLength = length;
      this.startQuizSession();
      this.startFlashSession();
      this.startTypingSession();
      this.persist();
    },

    setDailyGoal(goal: number) {
      const clamped = Math.min(200, Math.max(5, Math.round(goal) || 20));
      this.settings.dailyGoal = clamped;
      this.persist();
    },

    categoryLabel(filter: CategoryFilter): string {
      switch (filter) {
        case 'noun':
          return 'Nouns';
        case 'verb':
          return 'Verbs';
        case 'adjective':
          return 'Adjectives';
        case 'review':
          return 'Needs Review';
        default:
          return 'All Words';
      }
    },

    masteryLabel(wordId: number): 'New' | 'Learning' | 'Mastered' {
      return getMasteryLabel(this.progress[wordId]);
    },

    posMastered(pos: PartOfSpeech): number {
      return this.words.filter(
        (w) => w.part_of_speech === pos && getMasteryLabel(this.progress[w.id]) === 'Mastered',
      ).length;
    },

    posTotal(pos: PartOfSpeech): number {
      return this.words.filter((w) => w.part_of_speech === pos).length;
    },

    sentenceFor(wordId: number): ExampleSentence | null {
      if (this.customDataset) return null;
      return EXAMPLE_SENTENCES[wordId] ?? null;
    },

    sentenceAttribution(wordId: number): string {
      const s = this.sentenceFor(wordId);
      if (!s) return '';
      if (s.source === 'Fallback example') return 'Fallback example (not on Tatoeba)';
      if (s.source === 'Web lesson') return `Source: ${s.author}`;
      const tierLabel =
        s.tier === 'native' ? 'native speaker' : s.tier === 'fluent' ? 'fluent speaker' : 'community';
      return `Tatoeba · @${s.author} (${tierLabel}) · ${s.license}`;
    },

    tokenizeSentence(text: string): SentenceToken[] {
      const rawParts = text.trim().split(/\s+/);
      return rawParts.filter(Boolean).map((part) => {
        const match = part.match(/^([^\u0900-\u0963\u0966-\u097F]*)([\u0900-\u0963\u0966-\u097F]+)(.*)$/);
        if (!match) {
          return { text: part, clean: '', isWord: false, suffix: '' };
        }
        return {
          text: match[2],
          clean: match[2].normalize('NFC'),
          isWord: true,
          suffix: match[3] ?? '',
        };
      });
    },

    resolveWordInfo(rawWord: string): SelectedWordInfo | null {
      const clean = normalizeDevanagari(rawWord);
      if (!clean) return null;

      const cleanNoNukta = normalizeDevanagari(rawWord, true);
      const coreMatch =
        this.words.find((w) => normalizeDevanagari(w.devanagari) === clean) ??
        this.words.find((w) => normalizeDevanagari(w.devanagari, true) === cleanNoNukta);

      if (coreMatch) {
        return {
          word: coreMatch.devanagari,
          transliteration: coreMatch.transliteration,
          english: coreMatch.english,
          partOfSpeech: coreMatch.part_of_speech,
          note: 'In your 200-word list',
          audioUrl: this.customDataset ? null : `./audio/words/${coreMatch.id}.mp3`,
          coreWordId: coreMatch.id,
        };
      }

      const direct = Object.hasOwn(SENTENCE_GLOSSARY, clean) ? SENTENCE_GLOSSARY[clean] : undefined;
      const entry =
        direct ??
        Object.entries(SENTENCE_GLOSSARY).find(
          ([key]) => normalizeDevanagari(key, true) === cleanNoNukta,
        )?.[1];

      if (entry) {
        return {
          word: clean,
          transliteration: entry.tr,
          english: entry.en,
          partOfSpeech: entry.pos ?? '',
          note: entry.note ?? '',
          audioUrl: entry.audioId ? `./audio/glossary/${entry.audioId}.mp3` : null,
          coreWordId: null,
        };
      }

      return {
        word: clean,
        transliteration: '',
        english: 'Definition not in offline glossary yet.',
        partOfSpeech: '',
        note: 'You can still listen to its pronunciation below.',
        audioUrl: null,
        coreWordId: null,
      };
    },

    speakSentenceWord(
      rawWord: string,
      el?: EventTarget | null,
      options?: { silentOnBlocked?: boolean },
    ) {
      const item = this.resolveWordInfo(rawWord);
      if (!item) return;
      const silent = Boolean(options?.silentOnBlocked);
      if (!silent) this.audioError = '';
      if (playingWordTimer !== null) {
        window.clearTimeout(playingWordTimer);
        playingWordTimer = null;
      }
      if (playingWordEl) {
        delete playingWordEl.dataset.playing;
        playingWordEl = null;
      }
      if (el instanceof HTMLElement && el.isConnected) {
        el.dataset.playing = 'true';
        playingWordEl = el;
        playingWordTimer = window.setTimeout(() => {
          if (playingWordEl) {
            delete playingWordEl.dataset.playing;
            playingWordEl = null;
          }
          playingWordTimer = null;
        }, 550);
      }
      const onError = silent
        ? undefined
        : (msg: string) => {
            this.audioError = msg;
            this.audioErrorKey = '';
            this.announce(msg);
          };
      if (item.audioUrl) {
        playingKind = 'word';
        playAudioFile(item.audioUrl, 1, silent ? undefined : item.word, onError, {
          silentOnBlocked: silent,
          onEnded: () => {
            if (playingKind === 'word') playingKind = '';
          },
        });
      } else if (!silent) {
        playingKind = 'word';
        speakHindiTts(item.word, 0.88, onError);
      }
    },

    startWordHover(event: PointerEvent, rawWord: string) {
      if (!this.settings.hoverToPlay) return;
      if (event.pointerType !== 'mouse') return;
      if (event.buttons !== 0) return;
      if (playingKind === 'sentence') return;
      if (this.isListening || document.querySelector('dialog[open]')) return;
      this.cancelWordHover();
      const targetEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
      hoverWordTimer = window.setTimeout(() => {
        hoverWordTimer = null;
        if (!this.settings.hoverToPlay || this.isListening) return;
        if (playingKind === 'sentence') return;
        if (document.querySelector('dialog[open]')) return;
        if (targetEl && !targetEl.isConnected) return;
        this.speakSentenceWord(rawWord, targetEl, { silentOnBlocked: true });
      }, 100);
    },

    cancelWordHover() {
      if (hoverWordTimer !== null) {
        window.clearTimeout(hoverWordTimer);
        hoverWordTimer = null;
      }
    },

    handleWordLeave() {
      this.cancelWordHover();
      this.cancelWordPress();
    },

    toggleHoverToPlay() {
      this.settings.hoverToPlay = !this.settings.hoverToPlay;
      if (!this.settings.hoverToPlay) this.cancelWordHover();
      this.persist();
      this.announce(
        this.settings.hoverToPlay
          ? 'Hover pronunciation enabled for desktop.'
          : 'Hover pronunciation disabled.',
      );
    },

    startWordPress(event: PointerEvent, rawWord: string) {
      if (!event.isPrimary) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      suppressWordClickUntil = 0;
      this.cancelWordHover();
      this.cancelWordPress();
      wordPressStart = { x: event.clientX, y: event.clientY };
      const targetEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
      if (targetEl) {
        activeWordEl = targetEl;
        activeWordEl.dataset.holding = 'true';
      }
      wordPressTimer = window.setTimeout(() => {
        wordPressTimer = null;
        if (activeWordEl) {
          delete activeWordEl.dataset.holding;
          activeWordEl = null;
        }
        if (targetEl && !targetEl.isConnected) return;
        suppressWordClickUntil = Date.now() + 1000;
        navigator.vibrate?.(18);
        this.openWordModal(rawWord);
      }, 450);
    },

    moveWordPress(event: PointerEvent) {
      if (wordPressTimer === null || !event.isPrimary) return;
      if (Math.hypot(event.clientX - wordPressStart.x, event.clientY - wordPressStart.y) > 10) {
        this.cancelWordPress();
      }
    },

    cancelWordPress() {
      this.cancelWordHover();
      if (wordPressTimer !== null) {
        window.clearTimeout(wordPressTimer);
        wordPressTimer = null;
      }
      if (activeWordEl) {
        delete activeWordEl.dataset.holding;
        activeWordEl = null;
      }
    },

    handleWordClick(event: MouseEvent, rawWord: string) {
      this.cancelWordHover();
      this.cancelWordPress();
      if (suppressWordClickUntil > Date.now()) {
        suppressWordClickUntil = 0;
        return;
      }
      this.speakSentenceWord(rawWord, event.currentTarget);
    },

    handleWordContextMenu(event: MouseEvent, rawWord: string) {
      event.preventDefault();
      this.cancelWordPress();
      suppressWordClickUntil = Date.now() + 400;
      const dlg = document.getElementById('word-modal');
      if (dlg instanceof HTMLDialogElement && dlg.open) return;
      this.openWordModal(rawWord);
    },

    handleWordKeydown(event: KeyboardEvent, rawWord: string) {
      const key = event.key.toLowerCase();
      if (key === 'd' || key === 'i' || (event.key === 'Enter' && (event.altKey || event.shiftKey))) {
        event.preventDefault();
        this.cancelWordPress();
        this.openWordModal(rawWord);
      }
    },

    openWordModal(rawWord: string) {
      const info = this.resolveWordInfo(rawWord);
      if (!info) return;
      this.clearSpokenFeedback();
      this.selectedWord = info;

      const dlg = document.getElementById('word-modal');
      if (dlg instanceof HTMLDialogElement && !dlg.open) {
        dlg.showModal();
      }
      this.announce(`${info.word}: ${info.english}`);
    },

    speakSelectedWord(rate = 1) {
      const item = this.selectedWord;
      if (!item) return;
      this.audioError = '';
      const onError = (msg: string) => {
        this.audioError = msg;
        this.announce(msg);
      };
      if (item.audioUrl) {
        playAudioFile(item.audioUrl, rate, item.word, onError);
      } else {
        speakHindiTts(item.word, Math.min(1, rate * 0.88), onError);
      }
    },

    clearSpokenFeedback() {
      this.cancelWordPress();
      if (playingWordTimer !== null) {
        window.clearTimeout(playingWordTimer);
        playingWordTimer = null;
      }
      if (playingWordEl) {
        delete playingWordEl.dataset.playing;
        playingWordEl = null;
      }
      playingKind = '';
      stopListening();
      this.isListening = false;
      this.listeningTargetKey = '';
      this.lastSpokenTargetKey = '';
      this.spokenStatus = '';
      this.spokenInterim = '';
      this.spokenStatusMessage = '';
      this.spokenFeedback = null;
      this.spokenError = '';
      this.audioError = '';
      this.audioErrorKey = '';
    },

    speakWord(word: HindiWord, rate = 1, errorKey = '') {
      this.audioError = '';
      this.audioErrorKey = '';
      playingKind = 'word';
      const onError = (msg: string) => {
        this.audioError = msg;
        this.audioErrorKey = errorKey;
        this.announce(msg);
      };
      if (this.customDataset) {
        speakHindiTts(word.devanagari, Math.min(1, rate * 0.88), onError);
        return;
      }
      playAudioFile(`./audio/words/${word.id}.mp3`, rate, word.devanagari, onError, {
        onEnded: () => {
          if (playingKind === 'word') playingKind = '';
        },
      });
    },

    speakSentence(wordId: number, rate = 1, errorKey = '') {
      const sentence = this.sentenceFor(wordId);
      if (!sentence) return;
      this.audioError = '';
      this.audioErrorKey = '';
      this.cancelWordHover();
      playingKind = 'sentence';
      const onError = (msg: string) => {
        if (playingKind === 'sentence') playingKind = '';
        this.audioError = msg;
        this.audioErrorKey = errorKey;
        this.announce(msg);
      };
      if (this.customDataset) {
        speakHindiTts(sentence.devanagari, Math.min(1, rate * 0.88), onError);
        return;
      }
      playAudioFile(`./audio/sentences/${wordId}.mp3`, rate, sentence.devanagari, onError, {
        onEnded: () => {
          if (playingKind === 'sentence') playingKind = '';
        },
      });
    },

    speak(text: string, rate = 0.88) {
      this.audioError = '';
      this.audioErrorKey = '';
      playingKind = 'word';
      speakHindiTts(text, rate, (msg) => {
        this.audioError = msg;
        this.audioErrorKey = '';
        this.announce(msg);
      });
    },

    speakSlow(text: string) {
      this.speak(text, 0.58);
    },

    get totalAudioClips(): number {
      const glossaryIds = new Set<number>();
      for (const entry of Object.values(SENTENCE_GLOSSARY)) {
        if (entry.audioId) glossaryIds.add(entry.audioId);
      }
      return this.words.length * 2 + glossaryIds.size;
    },

    preloadActiveMedia() {
      if (this.customDataset) return;
      const urls = new Set<string>();
      const addWordBundle = (word: HindiWord | null | undefined, includeGlossary = true) => {
        if (!word) return;
        urls.add(`./audio/words/${word.id}.mp3`);
        const sentence = this.sentenceFor(word.id);
        if (sentence) {
          urls.add(`./audio/sentences/${word.id}.mp3`);
          if (includeGlossary) {
            for (const tok of this.tokenizeSentence(sentence.devanagari)) {
              if (!tok.isWord) continue;
              const info = this.resolveWordInfo(tok.clean);
              if (info?.audioUrl) urls.add(info.audioUrl);
            }
          }
        }
      };

      if (this.view === 'quiz') {
        addWordBundle(this.currentQuiz?.word, true);
        addWordBundle(this.quizQuestions[this.quizIndex + 1]?.word, false);
      } else if (this.view === 'flashcards') {
        addWordBundle(this.currentFlash, true);
        addWordBundle(this.flashQueue[this.flashIndex + 1], false);
      } else if (this.view === 'typing') {
        addWordBundle(this.currentTyping, true);
        addWordBundle(this.typingQueue[this.typingIndex + 1], false);
      }

      if (urls.size > 0) {
        preloadAudioUrls([...urls]);
      }
    },

    async cacheAllAudio() {
      if (this.audioCaching || !('caches' in window)) return;
      this.audioCaching = true;
      const urlSet = new Set<string>();
      for (const w of this.words) {
        urlSet.add(`./audio/words/${w.id}.mp3`);
        urlSet.add(`./audio/sentences/${w.id}.mp3`);
      }
      for (const entry of Object.values(SENTENCE_GLOSSARY)) {
        if (entry.audioId) {
          urlSet.add(`./audio/glossary/${entry.audioId}.mp3`);
        }
      }
      const urls = [...urlSet];
      const total = urls.length;
      let done = 0;
      let failed = 0;
      this.audioCacheStatus = `Caching 0 / ${total} clips…`;
      try {
        const cache = await caches.open('shabda-hindi-audio-v3');
        const batchSize = 8;
        for (let i = 0; i < urls.length; i += batchSize) {
          const batch = urls.slice(i, i + batchSize);
          await Promise.all(
            batch.map(async (relUrl) => {
              try {
                const absUrl = new URL(relUrl, window.location.href).href;
                const cacheKey = new Request(absUrl, { method: 'GET' });
                const existing = await cache.match(cacheKey);
                if (!existing) {
                  const res = await fetch(cacheKey);
                  if (res.status === 200) {
                    await cache.put(cacheKey, res);
                  } else {
                    failed += 1;
                  }
                }
              } catch {
                failed += 1;
              } finally {
                done += 1;
              }
            }),
          );
          this.audioCacheStatus = `Caching ${done} / ${total} clips…`;
        }
        this.audioCacheStatus =
          failed === 0
            ? `All ${total} Hindi audio clips saved for offline use.`
            : `Saved ${total - failed} / ${total} clips offline.`;
        this.announce(this.audioCacheStatus);
      } catch {
        this.audioCacheStatus = 'Could not cache audio clips on this device.';
      } finally {
        this.audioCaching = false;
      }
    },

    practiceSpeaking(targetText: string, targetKey: string) {
      if (this.isListening && this.listeningTargetKey === targetKey) {
        stopListening();
        this.isListening = false;
        this.listeningTargetKey = '';
        this.spokenStatus = '';
        this.spokenInterim = '';
        this.spokenStatusMessage = 'Stopped listening. Tap again to try.';
        this.lastSpokenTargetKey = targetKey;
        this.announce('Stopped listening.');
        return;
      }

      this.spokenFeedback = null;
      this.spokenError = '';
      this.spokenInterim = '';
      this.spokenStatusMessage = '';
      this.lastSpokenTargetKey = targetKey;

      if (!this.recognitionAvailable) {
        this.spokenError =
          'Speech recognition is not supported in this browser. Chrome on Android supports it.';
        this.announce(this.spokenError);
        return;
      }

      this.isListening = true;
      this.listeningTargetKey = targetKey;
      this.spokenStatus = 'starting';
      this.announce('Listening for Hindi pronunciation. Speak now.');

      const started = listenHindiOnce({
        onStart: () => {
          if (!this.isListening || this.listeningTargetKey !== targetKey) return;
          this.spokenStatus = 'listening';
        },
        onInterim: (transcript) => {
          if (!this.isListening || this.listeningTargetKey !== targetKey) return;
          this.spokenStatus = 'listening';
          this.spokenInterim = transcript;
        },
        onResult: (alternatives) => {
          const result = compareSpokenHindi(alternatives, targetText);
          this.spokenInterim = '';
          this.spokenStatusMessage = '';
          this.spokenFeedback = result;
          this.spokenError = '';
          this.lastSpokenTargetKey = targetKey;
          this.announce(result.feedback);
        },
        onError: (message) => {
          this.spokenInterim = '';
          this.spokenStatusMessage = '';
          this.spokenError = message;
          this.spokenFeedback = null;
          this.lastSpokenTargetKey = targetKey;
          this.announce(message);
        },
        onEnd: ({ gotResult, gotError }) => {
          this.isListening = false;
          this.listeningTargetKey = '';
          this.spokenStatus = '';
          this.spokenInterim = '';
          if (!gotResult && !gotError && !this.spokenError && !this.spokenFeedback) {
            this.spokenStatusMessage =
              'No speech was picked up. Check your microphone and tap again to retry.';
            this.announce(this.spokenStatusMessage);
          }
        },
      });

      if (!started) {
        this.isListening = false;
        this.listeningTargetKey = '';
        this.spokenStatus = '';
        this.spokenInterim = '';
      }
    },

    async triggerInstall() {
      const evt = this.installPromptEvent as
        | (Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> })
        | null;
      if (!evt) return;
      await evt.prompt();
      await evt.userChoice;
      this.canInstallPwa = false;
      this.installPromptEvent = null;
    },

    // Multiple Choice Quiz actions
    startQuizSession(customWords?: HindiWord[]) {
      const pool = customWords && customWords.length > 0 ? customWords : this.filteredPool;
      const chosen = customWords
        ? shuffle(customWords)
        : buildStudyQueue(pool, this.progress, this.settings.quizLength, {
            recentWordIds: this.recentWordIds,
            consecutiveWrong: this.consecutiveWrong,
          });
      this.quizQuestions = buildQuizQuestions(this.words, chosen, this.settings.quizDirection);
      this.quizIndex = 0;
      this.quizSelectedId = null;
      this.quizAnswered = false;
      this.quizCorrect = false;
      this.quizSummary = { answered: 0, correct: 0, missed: [] };
      if (this.quizQuestions.length === 0) {
        this.quizSummary = null;
      } else if (this.view === 'quiz') {
        this.preloadActiveMedia();
      }
    },

    answerQuiz(choiceId: number) {
      const q = this.currentQuiz;
      if (!q || this.quizAnswered) return;

      const isCorrect = choiceId === q.word.id;
      this.quizSelectedId = choiceId;
      this.quizAnswered = true;
      this.quizCorrect = isCorrect;

      this.recordWordOutcome(q.word.id, isCorrect);
      if (this.quizSummary) {
        this.quizSummary.answered += 1;
        if (isCorrect) {
          this.quizSummary.correct += 1;
        } else {
          this.quizSummary.missed.push(q.word);
        }
      }
      this.persist();

      const includeTr = this.settings.showTransliteration || q.direction === 'hi-to-tr';
      const label = includeTr
        ? `${q.word.transliteration} means ${q.word.english}.`
        : `${q.word.english}.`;
      this.announce(isCorrect ? `Correct! ${label}` : `Incorrect. ${label}`);
    },

    nextQuizQuestion() {
      this.clearSpokenFeedback();
      if (this.quizIndex + 1 >= this.quizQuestions.length) {
        this.quizIndex = this.quizQuestions.length;
        this.quizAnswered = false;
        this.persist();
        this.announce(
          `Quiz complete. You got ${this.quizSummary?.correct ?? 0} of ${this.quizSummary?.answered ?? 0} correct.`,
        );
      } else {
        this.quizIndex += 1;
        const usedIds = new Set(this.quizQuestions.slice(0, this.quizIndex).map((item) => item.word.id));
        const boost = this.pickMidSessionConfidenceWord(usedIds);
        if (boost) {
          const [boostQ] = buildQuizQuestions(this.words, [boost], this.settings.quizDirection);
          if (boostQ) {
            this.quizQuestions[this.quizIndex] = boostQ;
          }
        }
        this.quizSelectedId = null;
        this.quizAnswered = false;
        this.quizCorrect = false;
        this.persist();
        this.preloadActiveMedia();
      }
    },

    retryMissedQuiz() {
      if (!this.quizSummary || this.quizSummary.missed.length === 0) return;
      this.startQuizSession([...this.quizSummary.missed]);
      this.persist();
    },

    // Flashcard actions
    startFlashSession(customWords?: HindiWord[]) {
      const pool = customWords && customWords.length > 0 ? customWords : this.filteredPool;
      this.flashQueue = customWords
        ? shuffle(customWords)
        : buildStudyQueue(pool, this.progress, this.settings.quizLength, {
            recentWordIds: this.recentWordIds,
            consecutiveWrong: this.consecutiveWrong,
          });
      this.flashIndex = 0;
      this.flashRevealed = false;
      this.flashSummary = { answered: 0, correct: 0, missed: [] };
      if (this.view === 'flashcards' && this.flashQueue.length > 0) {
        this.preloadActiveMedia();
      }
    },

    toggleFlashReveal() {
      if (!this.currentFlash) return;
      this.flashRevealed = !this.flashRevealed;
      this.announce(
        this.flashRevealed
          ? this.settings.showTransliteration
            ? `Answer revealed: ${this.currentFlash.english}, ${this.currentFlash.transliteration}.`
            : `Answer revealed: ${this.currentFlash.english}.`
          : 'Card flipped to prompt.',
      );
    },

    rateFlashcard(gotIt: boolean) {
      const word = this.currentFlash;
      if (!word) return;
      this.clearSpokenFeedback();
      this.recordWordOutcome(word.id, gotIt);
      if (this.flashSummary) {
        this.flashSummary.answered += 1;
        if (gotIt) {
          this.flashSummary.correct += 1;
        } else {
          this.flashSummary.missed.push(word);
        }
      }

      if (this.flashIndex + 1 >= this.flashQueue.length) {
        this.flashIndex = this.flashQueue.length;
        this.persist();
        this.announce(
          `Flashcard session complete. ${this.flashSummary?.correct ?? 0} of ${this.flashSummary?.answered ?? 0} marked known.`,
        );
      } else {
        this.flashIndex += 1;
        const usedIds = new Set(this.flashQueue.slice(0, this.flashIndex).map((w) => w.id));
        const boost = this.pickMidSessionConfidenceWord(usedIds);
        if (boost) {
          this.flashQueue[this.flashIndex] = boost;
        }
        this.persist();
        this.flashRevealed = false;
        this.preloadActiveMedia();
        this.announce(gotIt ? 'Marked Got it. Next card.' : 'Marked Still learning. Next card.');
      }
    },

    retryMissedFlash() {
      if (!this.flashSummary || this.flashSummary.missed.length === 0) return;
      this.startFlashSession([...this.flashSummary.missed]);
      this.persist();
    },

    // Typing & Devanagari Script Test actions
    startTypingSession(customWords?: HindiWord[]) {
      const pool = customWords && customWords.length > 0 ? customWords : this.filteredPool;
      this.typingQueue = customWords
        ? shuffle(customWords)
        : buildStudyQueue(pool, this.progress, this.settings.quizLength, {
            recentWordIds: this.recentWordIds,
            consecutiveWrong: this.consecutiveWrong,
          });
      this.typingIndex = 0;
      this.typingInput = '';
      this.typingResult = null;
      this.typingShowHint = false;
      this.typingSummary = { answered: 0, correct: 0, missed: [] };
      this.buildScriptTiles();
      if (this.view === 'typing' && this.typingQueue.length > 0) {
        this.preloadActiveMedia();
      }
    },

    buildScriptTiles() {
      const word = this.currentTyping;
      if (!word) {
        this.typingTiles = [];
        return;
      }
      const correctAksharas = splitDevanagariAksharas(word.devanagari);
      const decoyPool: string[] = [];
      for (const other of shuffle(this.words)) {
        if (other.id === word.id) continue;
        for (const ak of splitDevanagariAksharas(other.devanagari)) {
          if (ak.trim() && !correctAksharas.includes(ak) && !decoyPool.includes(ak)) {
            decoyPool.push(ak);
          }
          if (decoyPool.length >= 4) break;
        }
        if (decoyPool.length >= 4) break;
      }
      this.typingTiles = shuffle([...correctAksharas, ...decoyPool]);
    },

    appendTile(tile: string) {
      if (this.typingResult) return;
      this.typingInput += tile;
      const inputEl = document.getElementById('typing-answer-input');
      if (inputEl instanceof HTMLInputElement) {
        inputEl.focus();
      }
    },

    clearTypingInput() {
      if (this.typingResult) return;
      this.typingInput = '';
      const inputEl = document.getElementById('typing-answer-input');
      if (inputEl instanceof HTMLInputElement) {
        inputEl.focus();
      }
    },

    backspaceTypingTile() {
      if (this.typingResult || !this.typingInput) return;
      const parts = splitDevanagariAksharas(this.typingInput);
      parts.pop();
      this.typingInput = parts.join('');
    },

    submitTypingAnswer() {
      const word = this.currentTyping;
      if (!word) return;
      if (this.typingResult) {
        this.nextTypingWord();
        return;
      }
      if (!this.typingInput.trim()) {
        this.announce('Please type an answer first.');
        return;
      }

      const result = checkTypingAnswer(word, this.settings.typingDirection, this.typingInput);
      this.typingResult = result;
      this.recordWordOutcome(word.id, result.correct);
      if (this.typingSummary) {
        this.typingSummary.answered += 1;
        if (result.correct) {
          this.typingSummary.correct += 1;
        } else {
          this.typingSummary.missed.push(word);
        }
      }
      this.persist();
      this.announce(result.feedback);
    },

    skipTypingWord() {
      const word = this.currentTyping;
      if (!word || this.typingResult) return;
      this.typingResult = {
        correct: false,
        exactMatch: false,
        normalizedExpected: [
          this.settings.typingDirection === 'en-to-hi-script'
            ? word.devanagari
            : this.settings.typingDirection === 'hi-to-en'
              ? word.english
              : word.transliteration,
        ],
        feedback: `Skipped. Answer: ${word.devanagari} (${word.transliteration}) — ${word.english}.`,
      };
      this.recordWordOutcome(word.id, false);
      if (this.typingSummary) {
        this.typingSummary.answered += 1;
        this.typingSummary.missed.push(word);
      }
      this.persist();
      this.announce(this.typingResult.feedback);
    },

    nextTypingWord() {
      this.clearSpokenFeedback();
      if (this.typingIndex + 1 >= this.typingQueue.length) {
        this.typingIndex = this.typingQueue.length;
        this.persist();
        this.announce(
          `Typing test complete. ${this.typingSummary?.correct ?? 0} of ${this.typingSummary?.answered ?? 0} correct.`,
        );
      } else {
        this.typingIndex += 1;
        const usedIds = new Set(this.typingQueue.slice(0, this.typingIndex).map((w) => w.id));
        const boost = this.pickMidSessionConfidenceWord(usedIds);
        if (boost) {
          this.typingQueue[this.typingIndex] = boost;
        }
        this.typingInput = '';
        this.typingResult = null;
        this.typingShowHint = false;
        this.buildScriptTiles();
        this.persist();
        this.preloadActiveMedia();
        window.setTimeout(() => {
          const inputEl = document.getElementById('typing-answer-input');
          if (inputEl instanceof HTMLInputElement) {
            inputEl.focus();
          }
        }, 20);
      }
    },

    retryMissedTyping() {
      if (!this.typingSummary || this.typingSummary.missed.length === 0) return;
      this.startTypingSession([...this.typingSummary.missed]);
      this.persist();
    },

    typingHintText(): string {
      const word = this.currentTyping;
      if (!word) return '';
      if (this.settings.typingDirection === 'hi-to-en') {
        const first = word.english.split('/')[0]?.trim() ?? word.english;
        return `Starts with "${first.slice(0, 2)}..." (${word.part_of_speech})`;
      }
      if (this.settings.typingDirection === 'en-to-hi-script') {
        const firstAkshara = splitDevanagariAksharas(word.devanagari)[0] ?? '';
        return `Starts with ${firstAkshara} · Transliteration: ${word.transliteration}`;
      }
      return `Starts with "${word.transliteration.slice(0, 2)}..." · Meaning: ${word.english}`;
    },

    // Word Bank actions
    toggleWordMastered(word: HindiWord) {
      const current = getMasteryLabel(this.progress[word.id]);
      if (current === 'Mastered') {
        const next = { ...this.progress };
        delete next[word.id];
        this.progress = next;
        this.announce(`${word.english} reset to New.`);
      } else {
        this.progress = {
          ...this.progress,
          [word.id]: {
            box: 4,
            correct: Math.max(3, (this.progress[word.id]?.correct ?? 0) + 1),
            incorrect: this.progress[word.id]?.incorrect ?? 0,
            streak: Math.max(3, this.progress[word.id]?.streak ?? 0),
            lastReviewedAt: Date.now(),
            nextReviewAt: Date.now() + 14 * 24 * 60 * 60 * 1000,
          },
        };
        this.announce(`${word.english} marked Mastered.`);
      }
      this.persist();
    },

    // Dialog helpers
    openDialog(id: string) {
      this.cancelWordPress();
      const el = document.getElementById(id);
      if (el instanceof HTMLDialogElement && !el.open) {
        this.importMessage = '';
        this.importIsError = false;
        el.showModal();
      }
    },

    closeDialog(id: string) {
      this.cancelWordPress();
      const el = document.getElementById(id);
      if (el instanceof HTMLDialogElement && el.open) {
        el.close();
      }
    },

    // JSON import / reset
    async handleJsonImport(event: Event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.files?.[0]) return;
      const file = input.files[0];
      if (file.size > 2 * 1024 * 1024) {
        this.importIsError = true;
        this.importMessage = 'That file is too large (maximum 2 MB for custom vocabulary JSON).';
        input.value = '';
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as unknown;
        const result = validateWordDataset(parsed);
        if (!result.ok) {
          this.importIsError = true;
          this.importMessage = result.error;
          return;
        }
        this.customDataset = result.dataset;
        this.progress = {};
        this.recentWordIds = [];
        this.consecutiveWrong = 0;
        this.startQuizSession();
        this.startFlashSession();
        this.startTypingSession();
        this.persist();
        this.importIsError = false;
        this.importMessage = `Loaded "${result.dataset.title}" (${result.dataset.words.length} words).`;
        this.announce(this.importMessage);
      } catch {
        this.importIsError = true;
        this.importMessage = 'Could not parse that file as valid JSON.';
      } finally {
        input.value = '';
      }
    },

    restoreBundledDataset() {
      this.customDataset = null;
      this.progress = {};
      this.recentWordIds = [];
      this.consecutiveWrong = 0;
      this.startQuizSession();
      this.startFlashSession();
      this.startTypingSession();
      this.persist();
      this.importIsError = false;
      this.importMessage = 'Restored the bundled 200 Hindi words list.';
      this.announce(this.importMessage);
    },

    exportProgress() {
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          datasetTitle: this.activeDataset.title,
          progress: this.progress,
          stats: this.stats,
        },
        null,
        2,
      );
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `shabda-progress-${getLocalDateKey()}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.announce('Exported study progress JSON.');
    },

    resetAllProgress() {
      const confirmed = window.confirm('Reset all mastery progress, streaks, and daily counts?');
      if (!confirmed) return;
      const defaults = getDefaultState();
      this.progress = defaults.progress;
      this.stats = getDefaultStats();
      this.recentWordIds = [];
      this.consecutiveWrong = 0;
      this.startQuizSession();
      this.startFlashSession();
      this.startTypingSession();
      this.persist();
      this.announce('All study progress has been reset.');
    },

    handleGlobalKeydown(event: KeyboardEvent) {
      // Ignore shortcuts while typing in an input/select/textarea or when a dialog is open
      if (document.querySelector('dialog[open]')) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (this.view === 'quiz' && this.currentQuiz) {
        if (!this.quizAnswered && ['1', '2', '3', '4'].includes(event.key)) {
          const idx = Number(event.key) - 1;
          const choice = this.currentQuiz.choices[idx];
          if (choice) {
            event.preventDefault();
            this.answerQuiz(choice.id);
          }
        } else if (this.quizAnswered && event.key === 'ArrowRight') {
          event.preventDefault();
          this.nextQuizQuestion();
        }
      } else if (this.view === 'flashcards' && this.currentFlash) {
        if (event.key === 'ArrowRight' && this.flashRevealed) {
          event.preventDefault();
          this.rateFlashcard(true);
        } else if (event.key === 'ArrowLeft' && this.flashRevealed) {
          event.preventDefault();
          this.rateFlashcard(false);
        }
      }
    },
  };
}
