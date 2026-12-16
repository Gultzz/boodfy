/**
 * Pure DSP post-processing & 16-bit mono PCM WAV encoder matching
 * BoodfySupertonicTtsModule.kt (`writeTrimmedPcm16Wav`) bit-for-bit:
 *
 * - Trims excessive dead digital silence emitted by diffusion TTS (< -52 dBFS = 0.0025)
 * - Preserves natural breathing room: 28 ms lead pad, 75 ms trail pad
 * - Applies smooth cosine micro-fades: 6 ms fade-in, 8 ms fade-out (zero clicks/pops)
 * - Emits standard 44-byte RIFF/WAVE header + PCM16 signed Little-Endian mono audio
 */

export const SILENCE_AMP_THRESHOLD = 0.0025; // ~ -52 dBFS
export const LEAD_PAD_MS = 28;
export const TRAIL_PAD_MS = 75;
export const FADE_IN_MS = 6;
export const FADE_OUT_MS = 8;

export interface EncodedWavResult {
  wavBytes: Uint8Array;
  sampleCount: number;
  durationSec: number;
}

function writeIntLE(dst: Uint8Array, offset: number, value: number): void {
  dst[offset] = value & 0xff;
  dst[offset + 1] = (value >>> 8) & 0xff;
  dst[offset + 2] = (value >>> 16) & 0xff;
  dst[offset + 3] = (value >>> 24) & 0xff;
}

function writeShortLE(dst: Uint8Array, offset: number, value: number): void {
  dst[offset] = value & 0xff;
  dst[offset + 1] = (value >>> 8) & 0xff;
}

export function encodeTrimmedPcm16Wav(
  samples: Float32Array | ArrayLike<number>,
  sampleRate: number,
): EncodedWavResult | null {
  const total = samples.length;
  if (total <= 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return null;
  }

  let firstNonSilent = 0;
  while (firstNonSilent < total && Math.abs(samples[firstNonSilent]!) < SILENCE_AMP_THRESHOLD) {
    firstNonSilent += 1;
  }

  let lastNonSilent = total - 1;
  while (
    lastNonSilent > firstNonSilent &&
    Math.abs(samples[lastNonSilent]!) < SILENCE_AMP_THRESHOLD
  ) {
    lastNonSilent -= 1;
  }

  let startIdx: number;
  let endIdx: number;
  if (firstNonSilent >= lastNonSilent) {
    startIdx = 0;
    endIdx = total;
  } else {
    const leadPad = Math.floor((sampleRate * LEAD_PAD_MS) / 1000);
    const trailPad = Math.floor((sampleRate * TRAIL_PAD_MS) / 1000);
    startIdx = Math.max(0, firstNonSilent - leadPad);
    endIdx = Math.min(total, lastNonSilent + 1 + trailPad);
  }

  const count = Math.max(1, endIdx - startIdx);
  const dataBytes = count * 2;
  const riffSize = 36 + dataBytes;
  const srInt = Math.round(sampleRate);
  const byteRate = srInt * 2;

  const fadeInSamples = Math.min(Math.floor((srInt * FADE_IN_MS) / 1000), Math.floor(count / 4));
  const fadeOutSamples = Math.min(Math.floor((srInt * FADE_OUT_MS) / 1000), Math.floor(count / 4));

  const wavBytes = new Uint8Array(44 + dataBytes);

  // "RIFF"
  wavBytes[0] = 0x52;
  wavBytes[1] = 0x49;
  wavBytes[2] = 0x46;
  wavBytes[3] = 0x46;
  writeIntLE(wavBytes, 4, riffSize);
  // "WAVE"
  wavBytes[8] = 0x57;
  wavBytes[9] = 0x41;
  wavBytes[10] = 0x56;
  wavBytes[11] = 0x45;
  // "fmt "
  wavBytes[12] = 0x66;
  wavBytes[13] = 0x6d;
  wavBytes[14] = 0x74;
  wavBytes[15] = 0x20;
  writeIntLE(wavBytes, 16, 16); // Subchunk1Size (PCM)
  writeShortLE(wavBytes, 20, 1); // AudioFormat = 1 (PCM)
  writeShortLE(wavBytes, 22, 1); // NumChannels = 1 (Mono)
  writeIntLE(wavBytes, 24, srInt);
  writeIntLE(wavBytes, 28, byteRate);
  writeShortLE(wavBytes, 32, 2); // BlockAlign = 2 bytes
  writeShortLE(wavBytes, 34, 16); // BitsPerSample = 16
  // "data"
  wavBytes[36] = 0x64;
  wavBytes[37] = 0x61;
  wavBytes[38] = 0x74;
  wavBytes[39] = 0x61;
  writeIntLE(wavBytes, 40, dataBytes);

  let pos = 44;
  for (let offset = 0; offset < count; offset += 1) {
    let v = samples[startIdx + offset]!;
    if (!Number.isFinite(v)) v = 0;

    if (fadeInSamples > 0 && offset < fadeInSamples) {
      const ratio = offset / fadeInSamples;
      v *= 0.5 * (1 - Math.cos(Math.PI * ratio));
    } else if (fadeOutSamples > 0 && offset >= count - fadeOutSamples) {
      const rem = (count - 1 - offset) / fadeOutSamples;
      v *= 0.5 * (1 - Math.cos(Math.PI * rem));
    }

    const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
    const pcm16 = Math.max(-32768, Math.min(32767, Math.trunc(clamped * 32767)));
    wavBytes[pos++] = pcm16 & 0xff;
    wavBytes[pos++] = (pcm16 >>> 8) & 0xff;
  }

  return {
    wavBytes,
    sampleCount: count,
    durationSec: count / srInt,
  };
}
