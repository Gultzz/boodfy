//! Pure Rust DSP post-processing & 16-bit mono PCM WAV encoder matching
//! Boodfy's exact acoustic pipeline:
//! - Silence trimming (< -52 dBFS = 0.0025)
//! - Dynamic breath padding (default 28 ms lead, 75 ms trail; up to 220 ms for suspense)
//! - Cosine micro-fades (6 ms fade-in, 8 ms fade-out)
//! - Soft-knee tanh limiter above 0.90 (zero clipping) + optional 1-pole warmth smoothing
//! - 44-byte RIFF/WAVE header + PCM16 signed Little-Endian mono

use serde::Deserialize;
use std::f64::consts::PI;

pub const SILENCE_AMP_THRESHOLD: f32 = 0.0025;
pub const DEFAULT_LEAD_PAD_MS: u32 = 28;
pub const DEFAULT_TRAIL_PAD_MS: u32 = 75;
pub const FADE_IN_MS: u32 = 6;
pub const FADE_OUT_MS: u32 = 8;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WavDspOptions {
    pub lead_pad_ms: Option<u32>,
    pub trail_pad_ms: Option<u32>,
    pub gain: Option<f32>,
    pub warmth: Option<f32>,
}

pub struct EncodedWav {
    pub wav_bytes: Vec<u8>,
    #[allow(dead_code)]
    pub sample_count: usize,
    pub duration_sec: f64,
}

#[inline]
fn soft_limit(v: f32) -> f32 {
    let abs_v = v.abs();
    if abs_v <= 0.9 {
        return v;
    }
    let excess = abs_v - 0.9;
    let shaped = 0.9 + 0.095 * (excess / 0.095).tanh();
    if v < 0.0 {
        -shaped
    } else {
        shaped
    }
}

pub fn encode_trimmed_pcm16_wav(
    samples: &[f32],
    sample_rate: u32,
    options: Option<&WavDspOptions>,
) -> Option<EncodedWav> {
    let total = samples.len();
    if total == 0 || sample_rate == 0 {
        return None;
    }

    let lead_pad_ms = options
        .and_then(|o| o.lead_pad_ms)
        .unwrap_or(DEFAULT_LEAD_PAD_MS)
        .clamp(8, 120);
    let trail_pad_ms = options
        .and_then(|o| o.trail_pad_ms)
        .unwrap_or(DEFAULT_TRAIL_PAD_MS)
        .clamp(30, 320);
    let gain = options
        .and_then(|o| o.gain)
        .unwrap_or(1.0)
        .clamp(0.75, 1.18);
    let warmth = options
        .and_then(|o| o.warmth)
        .unwrap_or(0.0)
        .clamp(0.0, 0.25);

    let mut first_non_silent = 0usize;
    while first_non_silent < total && samples[first_non_silent].abs() < SILENCE_AMP_THRESHOLD {
        first_non_silent += 1;
    }

    let mut last_non_silent = total - 1;
    while last_non_silent > first_non_silent
        && samples[last_non_silent].abs() < SILENCE_AMP_THRESHOLD
    {
        last_non_silent -= 1;
    }

    let (start_idx, end_idx, extra_trail_silence) = if first_non_silent >= last_non_silent {
        (0usize, total, 0usize)
    } else {
        let lead_pad = ((sample_rate as u64 * lead_pad_ms as u64) / 1000) as usize;
        let trail_pad = ((sample_rate as u64 * trail_pad_ms as u64) / 1000) as usize;
        let start = first_non_silent.saturating_sub(lead_pad);
        let desired_end = last_non_silent + 1 + trail_pad;
        let end = desired_end.min(total);
        let extra = if desired_end > total {
            let max_extra = ((sample_rate as u64 * 260) / 1000) as usize;
            (desired_end - total).min(max_extra)
        } else {
            0
        };
        (start, end, extra)
    };

    let speech_count = end_idx.saturating_sub(start_idx).max(1);
    let count = speech_count + extra_trail_silence;
    let data_bytes = (count * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = sample_rate * 2;

    let fade_in_samples =
        (((sample_rate as u64 * FADE_IN_MS as u64) / 1000) as usize).min(speech_count / 4);
    let fade_out_samples =
        (((sample_rate as u64 * FADE_OUT_MS as u64) / 1000) as usize).min(speech_count / 4);

    let mut wav = vec![0u8; 44 + data_bytes as usize];
    wav[0..4].copy_from_slice(b"RIFF");
    wav[4..8].copy_from_slice(&riff_size.to_le_bytes());
    wav[8..12].copy_from_slice(b"WAVE");
    wav[12..16].copy_from_slice(b"fmt ");
    wav[16..20].copy_from_slice(&16u32.to_le_bytes());
    wav[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM
    wav[22..24].copy_from_slice(&1u16.to_le_bytes()); // Mono
    wav[24..28].copy_from_slice(&sample_rate.to_le_bytes());
    wav[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    wav[32..34].copy_from_slice(&2u16.to_le_bytes()); // BlockAlign
    wav[34..36].copy_from_slice(&16u16.to_le_bytes()); // BitsPerSample
    wav[36..40].copy_from_slice(b"data");
    wav[40..44].copy_from_slice(&data_bytes.to_le_bytes());

    let mut pos = 44usize;
    let mut lp_prev = 0.0f32;
    for offset in 0..speech_count {
        let mut v = samples[start_idx + offset];
        if !v.is_finite() {
            v = 0.0;
        }
        if warmth > 0.0 {
            v = lp_prev * warmth + v * (1.0 - warmth);
            lp_prev = v;
        }
        if (gain - 1.0).abs() > f32::EPSILON {
            v = soft_limit(v * gain);
        }
        if fade_in_samples > 0 && offset < fade_in_samples {
            let ratio = offset as f64 / fade_in_samples as f64;
            v *= (0.5 * (1.0 - (PI * ratio).cos())) as f32;
        } else if fade_out_samples > 0 && offset >= speech_count - fade_out_samples {
            let rem = (speech_count - 1 - offset) as f64 / fade_out_samples as f64;
            v *= (0.5 * (1.0 - (PI * rem).cos())) as f32;
        }
        let clamped = v.clamp(-1.0, 1.0);
        let pcm16 = ((clamped * 32767.0) as i32).clamp(-32768, 32767) as i16;
        let bytes = pcm16.to_le_bytes();
        wav[pos] = bytes[0];
        wav[pos + 1] = bytes[1];
        pos += 2;
    }

    Some(EncodedWav {
        wav_bytes: wav,
        sample_count: count,
        duration_sec: count as f64 / sample_rate as f64,
    })
}

/// Decodes a standard 16-bit PCM mono/stereo WAV file into f32 samples for DSP post-processing.
#[allow(dead_code)]
pub fn decode_pcm16_wav(bytes: &[u8]) -> Option<(Vec<f32>, u32)> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]).max(1) as usize;
    let sample_rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
    let bits = u16::from_le_bytes([bytes[34], bytes[35]]);
    if sample_rate == 0 || bits != 16 {
        return None;
    }
    // Locate "data" chunk
    let mut cursor = 12usize;
    while cursor + 8 <= bytes.len() {
        let chunk_id = &bytes[cursor..cursor + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[cursor + 4],
            bytes[cursor + 5],
            bytes[cursor + 6],
            bytes[cursor + 7],
        ]) as usize;
        cursor += 8;
        if chunk_id == b"data" {
            let end = (cursor + chunk_size).min(bytes.len());
            let data = &bytes[cursor..end];
            let frame_bytes = 2 * channels;
            let frame_count = data.len() / frame_bytes;
            let mut out = Vec::with_capacity(frame_count);
            for i in 0..frame_count {
                let off = i * frame_bytes;
                let s = i16::from_le_bytes([data[off], data[off + 1]]);
                out.push(s as f32 / 32768.0);
            }
            return Some((out, sample_rate));
        }
        cursor = cursor.saturating_add(chunk_size);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_dead_silence_and_encodes_valid_riff() {
        let sr = 44100u32;
        let mut samples = vec![0.0f32; sr as usize];
        for i in (sr as usize * 3 / 10)..(sr as usize * 6 / 10) {
            samples[i] = 0.5 * (2.0 * std::f32::consts::PI * 440.0 * i as f32 / sr as f32).sin();
        }
        let encoded = encode_trimmed_pcm16_wav(&samples, sr, None).expect("valid wav");
        assert!(encoded.duration_sec > 0.38 && encoded.duration_sec < 0.43);
        assert_eq!(&encoded.wav_bytes[0..4], b"RIFF");
        assert_eq!(&encoded.wav_bytes[8..12], b"WAVE");
        assert_eq!(encoded.wav_bytes.len(), 44 + encoded.sample_count * 2);
    }
}
