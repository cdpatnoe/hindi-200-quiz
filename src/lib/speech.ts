import { normalizeDevanagari } from './typing';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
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

export function stopSpeaking(): void {
  if (!isSpeechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}

export function speakHindi(text: string, rate = 0.88): boolean {
  if (!isSpeechSupported()) return false;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'hi-IN';
    utterance.rate = rate;

    const voices = synth.getVoices();
    const hindiVoice =
      voices.find((v) => v.lang.toLowerCase() === 'hi-in') ??
      voices.find((v) => v.lang.toLowerCase().startsWith('hi'));
    if (hindiVoice) {
      utterance.voice = hindiVoice;
    }

    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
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
  const best = alternatives[0]?.trim() ?? '';
  const stripPunct = (s: string) =>
    normalizeDevanagari(s, true).replace(/[।,.!?;:'"()-]/g, '').trim();
  const targetClean = stripPunct(targetDevanagari);

  const matchedAlt = alternatives.find((alt) => {
    const cleaned = stripPunct(alt);
    return cleaned === targetClean || cleaned.includes(targetClean) || targetClean.includes(cleaned);
  });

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
    try {
      activeRecognition.abort();
    } catch {
      // Ignore
    }
    activeRecognition = null;
  }
}

export function listenHindiOnce(handlers: {
  onResult: (alternatives: string[]) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): boolean {
  const Ctor = getRecognitionCtor();
  if (!Ctor) return false;

  stopListening();
  stopSpeaking();

  try {
    const recognition = new Ctor();
    recognition.lang = 'hi-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 3;

    recognition.onresult = (event) => {
      const alternatives: string[] = [];
      const firstResult = event.results[0];
      if (firstResult) {
        for (let i = 0; i < firstResult.length; i += 1) {
          const item = firstResult[i];
          if (item?.transcript) alternatives.push(item.transcript);
        }
      }
      handlers.onResult(alternatives);
    };

    recognition.onerror = (event) => {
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
      if (activeRecognition === recognition) {
        activeRecognition = null;
      }
      handlers.onEnd();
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
