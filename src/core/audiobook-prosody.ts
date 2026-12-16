import type { SupertonicLang } from '@/core/audiobook-text';
import type { WavDspOptions } from '@/core/wav-dsp';

/**
 * 100% Offline Expressive Prosody & Emotion Analyzer for Supertonic 3.
 *
 * Analyzes punctuation (?, !, ?!, ...), dialogue markers (— / "..."), narrator
 * speech-verb tags (even when the verb sits at the start of the immediately
 * following chunk!), and multilingual emotional cues (PT, EN, ES, FR, KO)
 * in < 0.1 ms to drive Supertonic 3's native `speed`, `numSteps`, `silenceScale`,
 * text phrasing, and DSP breath/presence envelope.
 */

export type NarrationMood =
  | 'neutral'
  | 'question'
  | 'surprise_fear'
  | 'suspense_whisper'
  | 'humor_joy'
  | 'sad_reflective'
  | 'dialogue';

export interface ChunkProsodyPlan {
  mood: NarrationMood;
  /** Clean text sent directly to Supertonic 3 (without raw leading em-dash artifacts) */
  ttsText: string;
  /** Calibrated native synthesis speed around baseline 1.15x */
  speed: number;
  /** Flow-matching steps (auto-boosted +1/+2 on expressive lines for richer pitch contours) */
  numSteps: number;
  /** Internal pause scale passed to Supertonic 3 */
  silenceScale: number;
  /** Per-mood acoustic DSP post-processing (breath pads, dynamic presence, intimacy warmth) */
  dsp: Required<WavDspOptions>;
}

const SPEECH_TAG_LEAD_RE =
  /^(?:—\s*)?(?:disse|falou|perguntou|respondeu|gritou|berrou|sussurrou|murmurou|cochichou|riu|gargalhou|sorriu|brincou|chorou|solu[çc]ou|suspirou|exclamou|ofegou|gaguejou|balbuciou|alertou|ordenou|implorou|said|asked|replied|whispered|murmured|shouted|screamed|yelled|laughed|chucked|chuckled|smiled|joked|cried|sobbed|sighed|gasped|exclaimed|dijo|pregunt[óo]|susurr[óo]|grit[óo]|ri[óo]|llor[óo]|suspir[óo]|dit|demanda|murmura|chuchota|cria|rit|pleura|soupira)\b/i;

const WHISPER_SUSPENSE_RE =
  /\b(?:sussurr\w*|murmur\w*|cochich\w*|sil[êe]nci\w*|sombra\w*|escuro|escurid[ãa]o|medo|pavor|terror|arrepio\w*|arrepi\w*|trem[ei]\w*|espreit\w*|sombri\w*|sinistr\w*|fantasm\w*|passos?\s+na|calafrio\w*|segredo|baixinho|devagar|cautela|escond\w*|whisper\w*|murmur\w*|silence|silent|shadow\w*|darkness|afraid|fear\w*|trembl\w*|creep\w*|eerie|quietly|hush\w*|secret|susurr\w*|oscur\w*|miedo|sombra\w*|tembl\w*|silencio|chuchot\w*|murmur\w*|peur|ombre\w*|obscur\w*)\b/i;

const SURPRISE_SHOCK_RE =
  /\b(?:socorro|cuidado|corra|corram|fuja|fujam|pare|parem|meu\s+deus|nossa|caramba|imposs[íi]vel|absurdo|estrondo|explos[ãa]o|gritou|gritaram|berrou|berraram|p[âa]nico|susto|assustad\w*|repente|s[úu]bito|inesperad\w*|alarme|perigo|fogo|atacar|depressa|r[áa]pido|help|watch\s+out|run|stop|oh\s+my\s+god|impossible|suddenly|shouted|screamed|yelled|panic|shock\w*|danger|crash|bang|boom|hurry|cuidado|corre|socorro|grit[óo]|p[áa]nico|repente|peligro|au\s+secours|attention|cours|cria|panique|soudain|danger)\b/i;

const HUMOR_JOY_RE =
  /\b(?:riu|riram|rindo|gargalh\w*|sorriu|sorriram|sorrindo|sorriso|brincou|brincadeira|piada|engra[çc]ad\w*|hil[áa]ri\w*|divertid\w*|com[ée]dia|alegre\w*|alegria|feliz|felicidade|ir[ôo]nic\w*|sarc[áa]stic\w*|haha+|hehe+|kkk+|laughed|laughing|chuckl\w*|smil\w*|jok\w*|funny|hilarious|amusing|cheerful|joy\w*|happy|witty|ri[óo]|riendo|sonri\w*|broma|gracios\w*|divertid\w*|alegre|rit|riant|souri\w*|blague|dr[ôo]le|amusant\w*|joyeux)\b/i;

const SAD_REFLECTIVE_RE =
  /\b(?:chorou|chorando|chorar|l[áa]grima\w*|solu[çc]\w*|triste\w*|saudade\w*|suspir\w*|sozinh\w*|solid[ãa]o|melancoli\w*|luto|adeus|partiu|perdeu|perda|dor\b|m[áa]goa|despedida|lament\w*|vazio|cried|crying|tears?|sobbed|sad\w*|lonely|loneliness|sigh\w*|grief|mourn\w*|farewell|goodbye|loss|heartbreak|sorrow|llor\w*|l[áa]grima\w*|triste\w*|soledad|suspir\w*|adi[óo]s|dolor|pleur\w*|larme\w*|triste\w*|solitude|soupir\w*|adieu|chagrin)\b/i;

const INTERROGATIVE_START_RE =
  /^(?:o\s+que|por\s+que|por\s+qu[êe]|quem|onde|aonde|quando|como|qual|quais|quanto|quanta|quantos|quantas|ser[áa]\s+que|acaso|por\s+acaso|voc[êe]\s+(?:sabe|acha|viu|ouviu|lembra|quer|pode)|what|why|who|where|when|how|which|whose|could|would|should|did|does|do|is|are|was|were|have|has|qu[ée]|por\s+qu[ée]|qui[ée]n|d[óo]nde|cu[áa]ndo|c[óo]mo|cu[áa]l|pourquoi|qui|o[ùu]|quand|comment|est-ce\s+que)\b/i;

const NEUTRAL_DSP: Required<WavDspOptions> = {
  leadPadMs: 28,
  trailPadMs: 75,
  gain: 1.0,
  warmth: 0,
};

function stripLeadingDialogueDash(text: string): { clean: string; isDialogue: boolean } {
  const trimmed = text.trim();
  if (/^[—–]\s*/.test(trimmed)) {
    return { clean: trimmed.replace(/^[—–]\s*/, '').trim(), isDialogue: true };
  }
  if (/^["'“«].+["'”»][.!?…]*$/.test(trimmed)) {
    return { clean: trimmed, isDialogue: true };
  }
  return { clean: trimmed, isDialogue: false };
}

function clampSpeed(value: number): number {
  return Math.round(Math.max(0.75, Math.min(1.65, value)) * 100) / 100;
}

/**
 * Analyzes a single chunk (with optional adjacent chunks for speech-verb tag lookahead)
 * and computes optimal Supertonic 3 + DSP prosody parameters 100% offline.
 */
export function analyzeChunkProsody(params: {
  text: string;
  prevText?: string;
  nextText?: string;
  lang: SupertonicLang;
  baselineSpeed: number;
  baseSteps: number;
  expressiveMode: boolean;
}): ChunkProsodyPlan {
  const { clean, isDialogue } = stripLeadingDialogueDash(params.text);
  const safeBaseSpeed = Number.isFinite(params.baselineSpeed) ? params.baselineSpeed : 1.15;
  const safeBaseSteps = Math.max(4, Math.min(12, Math.round(params.baseSteps)));

  if (!params.expressiveMode || !clean) {
    return {
      mood: 'neutral',
      ttsText: clean || params.text.trim(),
      speed: clampSpeed(safeBaseSpeed),
      numSteps: safeBaseSteps,
      silenceScale: 0.12,
      dsp: { ...NEUTRAL_DSP },
    };
  }

  // If the next chunk starts with a speech-verb tag ("sussurrou Clara...", "gritou ele..."),
  // use its first 80 chars as emotional direction for THIS spoken line!
  const nextTrim = (params.nextText ?? '').trim();
  const nextIsSpeechTag = Boolean(nextTrim && SPEECH_TAG_LEAD_RE.test(nextTrim));
  const combinedContext = nextIsSpeechTag
    ? `${clean} ${nextTrim.slice(0, 80)}`
    : clean;

  const endsQuestion = /\?["'”’)\]]*$/.test(clean);
  const endsExclamation = /!["'”’)\]]*$/.test(clean);
  const hasInterrobang = /(?:\?!|!\?)["'”’)\]]*$/.test(clean);
  const hasEllipsis = /\.\.\.|…/.test(clean);
  const endsEllipsis = /\.\.\.["'”’)\]]*$/.test(clean);
  const startsInterrogative = INTERROGATIVE_START_RE.test(clean.replace(/^["'“«(]+/, ''));

  // Count capitalized shouting words (3+ uppercase letters like "NÃO", "CORRA", "PARE")
  const shoutWords = (clean.match(/\b[A-ZÁÉÍÓÚÂÊÔÃÕÇ]{3,}\b/g) ?? []).filter(
    (w) => !/^(?:CPF|CNPJ|ONU|EUA|DNA|PDF|PIB|GPS|USB|HTTP|WWW|III|VII|VIII|XII)$/.test(w),
  );
  const hasShoutCaps = shoutWords.length >= 1;

  const hasWhisperOrSuspense = WHISPER_SUSPENSE_RE.test(combinedContext);
  const hasSurpriseOrShock = SURPRISE_SHOCK_RE.test(combinedContext);
  const hasHumorOrJoy = HUMOR_JOY_RE.test(combinedContext);
  const hasSadness = SAD_REFLECTIVE_RE.test(combinedContext);

  // 1. Interrobang (?!) or Strong Shock / Panic / Warning / Exclamation with urgent cues
  if (
    hasInterrobang ||
    (endsExclamation && (hasSurpriseOrShock || hasShoutCaps)) ||
    (hasSurpriseOrShock && (endsExclamation || isDialogue || hasShoutCaps))
  ) {
    // Ensure Supertonic 3 sees crisp exclamation punctuation for strong energy
    const ttsText =
      hasInterrobang || endsExclamation
        ? clean
        : `${clean.replace(/\.+$/, '')}!`;
    return {
      mood: 'surprise_fear',
      ttsText,
      speed: clampSpeed(safeBaseSpeed * (hasInterrobang ? 0.98 : 1.04)),
      numSteps: Math.min(10, safeBaseSteps + 2),
      silenceScale: 0.1,
      dsp: {
        leadPadMs: 20,
        trailPadMs: 120,
        gain: 1.08,
        warmth: 0,
      },
    };
  }

  // 2. Whisper / Fear / Suspense (hushed deliberate pacing + dramatic trail pause)
  if (
    (hasWhisperOrSuspense && !endsExclamation) ||
    (endsEllipsis && !hasHumorOrJoy && !hasSadness)
  ) {
    // If it's also a whispered question ("— Quem está aí? — sussurrou"), keep "?" and slower hushed voice!
    return {
      mood: 'suspense_whisper',
      ttsText: clean,
      speed: clampSpeed(safeBaseSpeed * (endsQuestion ? 0.88 : 0.86)),
      numSteps: Math.min(10, safeBaseSteps + 1),
      silenceScale: 0.24,
      dsp: {
        leadPadMs: 42,
        trailPadMs: endsEllipsis ? 220 : 190,
        gain: 0.88,
        warmth: 0.14,
      },
    };
  }

  // 3. Question ("?") — isolated chunk with unhurried pace + extra step for crisp rising pitch
  if (endsQuestion || (startsInterrogative && clean.includes('?'))) {
    return {
      mood: 'question',
      ttsText: clean,
      speed: clampSpeed(safeBaseSpeed * 0.93),
      numSteps: Math.min(10, safeBaseSteps + 1),
      silenceScale: 0.16,
      dsp: {
        leadPadMs: 32,
        trailPadMs: 165,
        gain: 1.02,
        warmth: 0,
      },
    };
  }

  // 4. Humor / Joy / Lighthearted banter
  if (hasHumorOrJoy) {
    return {
      mood: 'humor_joy',
      ttsText: clean,
      speed: clampSpeed(safeBaseSpeed * 1.03),
      numSteps: Math.min(10, safeBaseSteps + 1),
      silenceScale: 0.12,
      dsp: {
        leadPadMs: 24,
        trailPadMs: 115,
        gain: 1.04,
        warmth: 0,
      },
    };
  }

  // 5. Sadness / Melancholy / Deep reflection
  if (hasSadness) {
    return {
      mood: 'sad_reflective',
      ttsText: clean,
      speed: clampSpeed(safeBaseSpeed * 0.89),
      numSteps: Math.min(10, safeBaseSteps + 1),
      silenceScale: 0.22,
      dsp: {
        leadPadMs: 38,
        trailPadMs: 195,
        gain: 0.92,
        warmth: 0.1,
      },
    };
  }

  // 6. General Exclamation ("!") without panic/humor/sadness — lively emphasis
  if (endsExclamation) {
    return {
      mood: 'surprise_fear',
      ttsText: clean,
      speed: clampSpeed(safeBaseSpeed * 1.01),
      numSteps: Math.min(10, safeBaseSteps + 1),
      silenceScale: 0.11,
      dsp: {
        leadPadMs: 22,
        trailPadMs: 115,
        gain: 1.06,
        warmth: 0,
      },
    };
  }

  // 7. Character Dialogue ("—" or quoted speech) — distinct natural conversational rhythm
  if (isDialogue) {
    return {
      mood: 'dialogue',
      ttsText: clean,
      speed: clampSpeed(safeBaseSpeed * (hasEllipsis ? 0.92 : 0.97)),
      numSteps: safeBaseSteps,
      silenceScale: hasEllipsis ? 0.2 : 0.15,
      dsp: {
        leadPadMs: 36,
        trailPadMs: 130,
        gain: 1.02,
        warmth: 0,
      },
    };
  }

  // 8. Mid-sentence ellipsis in narration (slight dramatic pause)
  if (hasEllipsis) {
    return {
      mood: 'neutral',
      ttsText: clean,
      speed: clampSpeed(safeBaseSpeed * 0.95),
      numSteps: safeBaseSteps,
      silenceScale: 0.18,
      dsp: {
        leadPadMs: 30,
        trailPadMs: 135,
        gain: 0.98,
        warmth: 0,
      },
    };
  }

  // 9. Standard Neutral Narration — fast crisp baseline 1.15x
  return {
    mood: 'neutral',
    ttsText: clean,
    speed: clampSpeed(safeBaseSpeed),
    numSteps: safeBaseSteps,
    silenceScale: 0.12,
    dsp: { ...NEUTRAL_DSP },
  };
}
