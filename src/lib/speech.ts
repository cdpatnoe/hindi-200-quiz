import { normalizeDevanagari } from './typing';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly isFinal?: boolean;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex?: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function isRecognitionSupported(): boolean {
  return getRecognitionCtor() !== null;
}

const AUDIO_CACHE_MAX = 40;
const audioCache = new Map<string, HTMLAudioElement>();
let activeAudio: HTMLAudioElement | null = null;
let speakTimer: number | null = null;
let activeVoicesChangedHandler: (() => void) | null = null;

function clampRate(rate: number, fallback: number): number {
  const safe = Number.isFinite(rate) ? rate : fallback;
  return Math.min(2, Math.max(0.5, safe));
}

function shouldSkipPreload(): boolean {
  if (typeof navigator === 'undefined') return true;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } }).connection;
  return Boolean(conn?.saveData);
}

function getOrCreateAudio(url: string): HTMLAudioElement {
  const existing = audioCache.get(url);
  if (existing) {
    // Refresh LRU order
    audioCache.delete(url);
    audioCache.set(url, existing);
    return existing;
  }
  const audio = new Audio();
  audio.preload = 'auto';
  if ('preservesPitch' in audio) {
    audio.preservesPitch = true;
  }
  audio.src = url;
  audioCache.set(url, audio);
  if (audioCache.size > AUDIO_CACHE_MAX) {
    for (const [key, entry] of audioCache) {
      if (audioCache.size <= AUDIO_CACHE_MAX) break;
      if (entry === activeAudio) continue;
      entry.onerror = null;
      entry.onended = null;
      audioCache.delete(key);
    }
  }
  return audio;
}

export function preloadAudioUrls(urls: string[]): void {
  if (typeof Audio === 'undefined' || shouldSkipPreload()) return;
  for (const url of urls) {
    if (!url || audioCache.has(url)) continue;
    try {
      getOrCreateAudio(url);
    } catch {
      // Ignore preload failures cleanly
    }
  }
}

export function stopSpeaking(): void {
  if (speakTimer !== null) {
    window.clearTimeout(speakTimer);
    speakTimer = null;
  }
  if (activeVoicesChangedHandler && isSpeechSupported()) {
    try {
      window.speechSynthesis.removeEventListener('voiceschanged', activeVoicesChangedHandler);
    } catch {
      // Ignore
    }
    activeVoicesChangedHandler = null;
  }
  if (activeAudio) {
    activeAudio.onerror = null;
    activeAudio.onended = null;
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      // Ignore
    }
    activeAudio = null;
  }
  if (!isSpeechSupported()) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }
  } catch {
    // Ignore
  }
}

function findHindiVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  return (
    voices.find((v) => v.lang.toLowerCase() === 'hi-in') ??
    voices.find((v) => v.lang.toLowerCase().startsWith('hi')) ??
    null
  );
}

/**
 * Fallback Web Speech API playback with Chrome/Android safeguards:
 * - Waits briefly for async voiceschanged if getVoices() is initially empty
 * - Resumes paused synthesis state
 * - Avoids same-tick cancel() + speak() drop bug
 * - Surfaces clear error text instead of silent failure when no Hindi voice exists
 */
export function speakHindiTts(
  text: string,
  rate = 0.88,
  onError?: (message: string) => void,
): boolean {
  if (!isSpeechSupported()) {
    onError?.('Speech synthesis is not available in this browser.');
    return false;
  }

  try {
    const synth = window.speechSynthesis;
    stopSpeaking();
    const safeRate = clampRate(rate, 0.88);

    const startUtterance = () => {
      const voices = synth.getVoices();
      const hindiVoice = findHindiVoice(voices);

      if (voices.length > 0 && !hindiVoice) {
        onError?.(
          'No Hindi voice is installed on this device. Install Hindi under Settings → Accessibility / Text-to-speech, or use the bundled 200-word audio.',
        );
        return;
      }

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'hi-IN';
      utterance.rate = safeRate;
      if (hindiVoice) {
        utterance.voice = hindiVoice;
      }
      utterance.onerror = (event) => {
        if (event.error === 'interrupted' || event.error === 'canceled') return;
        onError?.('Audio playback failed on this device. Check volume or Hindi TTS voice settings.');
      };

      if (synth.paused) {
        synth.resume();
      }
      synth.speak(utterance);
    };

    // If voices aren't loaded yet (common on first tap in Chrome), wait briefly for voiceschanged.
    if (synth.getVoices().length === 0) {
      let started = false;
      const runOnce = () => {
        if (started) return;
        started = true;
        if (speakTimer !== null) {
          window.clearTimeout(speakTimer);
          speakTimer = null;
        }
        if (activeVoicesChangedHandler === runOnce) {
          activeVoicesChangedHandler = null;
        }
        synth.removeEventListener('voiceschanged', runOnce);
        startUtterance();
      };
      activeVoicesChangedHandler = runOnce;
      synth.addEventListener('voiceschanged', runOnce);
      speakTimer = window.setTimeout(runOnce, 250);
    } else {
      // Short delay avoids Chromium dropping speak() right after cancel().
      speakTimer = window.setTimeout(startUtterance, 40);
    }
    return true;
  } catch {
    onError?.('Unable to start Hindi speech playback.');
    return false;
  }
}

export function playAudioFile(
  url: string,
  rate = 1,
  fallbackText?: string,
  onError?: (message: string) => void,
  options?: { silentOnBlocked?: boolean; onEnded?: () => void },
): void {
  stopSpeaking();
  const silent = Boolean(options?.silentOnBlocked);
  const onEnded = options?.onEnded;

  const audio = getOrCreateAudio(url);
  audio.playbackRate = clampRate(rate, 1);
  if ('preservesPitch' in audio) {
    audio.preservesPitch = true;
  }
  try {
    if (audio.readyState > 0) {
      audio.currentTime = 0;
    }
  } catch {
    // Ignore if not yet seekable
  }

  activeAudio = audio;

  audio.onerror = () => {
    if (activeAudio !== audio) return;
    activeAudio = null;
    audioCache.delete(url);
    onEnded?.();
    if (silent) return;
    if (fallbackText) {
      speakHindiTts(fallbackText, Math.min(1, clampRate(rate, 1) * 0.88), onError);
    } else {
      onError?.('Could not play Hindi audio clip.');
    }
  };

  audio.onended = () => {
    if (activeAudio === audio) {
      activeAudio = null;
      onEnded?.();
    }
  };

  try {
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (activeAudio !== audio) return;
        activeAudio = null;
        onEnded?.();
        if (silent) return;
        if (fallbackText) {
          speakHindiTts(fallbackText, Math.min(1, clampRate(rate, 1) * 0.88), onError);
        } else {
          onError?.('Audio playback was blocked. Tap the button again or check device mute switch.');
        }
      });
    }
  } catch {
    if (activeAudio !== audio) return;
    activeAudio = null;
    onEnded?.();
    if (silent) return;
    if (fallbackText) {
      speakHindiTts(fallbackText, Math.min(1, clampRate(rate, 1) * 0.88), onError);
    } else {
      onError?.('Could not start Hindi audio clip.');
    }
  }
}

/**
 * Legacy helper kept for tests/fallback calls.
 */
export function speakHindi(text: string, rate = 0.88): boolean {
  return speakHindiTts(text, rate);
}

export interface SpokenComparison {
  transcript: string;
  matched: boolean;
  feedback: string;
}

export function compareSpokenHindi(
  alternatives: string[],
  targetDevanagari: string,
): SpokenComparison {
  const best = alternatives.find((a) => a.trim().length > 0)?.trim() ?? '';
  const stripPunct = (s: string) =>
    normalizeDevanagari(s, true).replace(/[।॥,.!?;:'"()-]/g, '').trim();
  const targetClean = stripPunct(targetDevanagari);

  const matchedAlt =
    targetClean.length > 0
      ? alternatives.find((alt) => {
          const cleaned = stripPunct(alt);
          if (!cleaned) return false;
          return cleaned === targetClean || cleaned.includes(targetClean) || targetClean.includes(cleaned);
        })
      : undefined;

  if (matchedAlt) {
    return {
      transcript: matchedAlt.trim(),
      matched: true,
      feedback: `Heard "${matchedAlt.trim()}" — great match!`,
    };
  }

  return {
    transcript: best,
    matched: false,
    feedback: best
      ? `Heard "${best}". Target: ${targetDevanagari}. Try again slowly.`
      : 'No speech detected. Try speaking closer to the microphone.',
  };
}

let activeRecognition: SpeechRecognitionLike | null = null;

export function stopListening(): void {
  if (activeRecognition) {
    const rec = activeRecognition;
    activeRecognition = null;
    rec.onstart = null;
    rec.onaudiostart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      rec.abort();
    } catch {
      // Ignore
    }
  }
}

export function listenHindiOnce(handlers: {
  onStart?: () => void;
  onInterim?: (transcript: string) => void;
  onResult: (alternatives: string[]) => void;
  onError: (message: string) => void;
  onEnd: (meta: { gotResult: boolean; gotError: boolean }) => void;
}): boolean {
  const Ctor = getRecognitionCtor();
  if (!Ctor) return false;

  stopListening();
  stopSpeaking();

  try {
    const recognition = new Ctor();
    recognition.lang = 'hi-IN';
    recognition.interimResults = true;
    recognition.maxAlternatives = 3;

    let gotResult = false;
    let gotError = false;
    let startedNotified = false;
    const notifyStart = () => {
      if (activeRecognition !== recognition || startedNotified) return;
      startedNotified = true;
      handlers.onStart?.();
    };

    recognition.onstart = notifyStart;
    recognition.onaudiostart = notifyStart;

    recognition.onresult = (event) => {
      if (activeRecognition !== recognition) return;
      const latestResult = event.results[event.results.length - 1];
      if (!latestResult) return;

      const isFinal = latestResult.isFinal !== false;
      if (!isFinal) {
        let interim = '';
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i]?.[0]?.transcript;
          if (item) interim += (interim ? ' ' : '') + item.trim();
        }
        if (interim) handlers.onInterim?.(interim);
        return;
      }

      const alternatives: string[] = [];
      for (let i = 0; i < latestResult.length; i += 1) {
        const item = latestResult[i];
        if (item?.transcript) alternatives.push(item.transcript);
      }
      gotResult = true;
      handlers.onResult(alternatives);
    };

    recognition.onerror = (event) => {
      if (activeRecognition !== recognition) return;
      if (event.error === 'aborted') return;
      gotError = true;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        handlers.onError('Microphone permission denied. Allow microphone access in browser settings.');
      } else if (event.error === 'no-speech') {
        handlers.onError('No speech heard. Tap Speak and try again.');
      } else if (event.error === 'network') {
        handlers.onError('Speech recognition needs an internet connection (or an offline Hindi pack in Android Settings).');
      } else {
        handlers.onError(`Could not recognize speech (${event.error}).`);
      }
    };

    recognition.onend = () => {
      if (activeRecognition !== recognition) return;
      activeRecognition = null;
      handlers.onEnd({ gotResult, gotError });
    };

    activeRecognition = recognition;
    recognition.start();
    return true;
  } catch {
    activeRecognition = null;
    handlers.onError('Unable to start microphone listening.');
    return false;
  }
}
