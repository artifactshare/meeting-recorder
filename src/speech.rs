//! Tells speech from silence, so that the speech models rest while nobody talks.

use std::collections::VecDeque;
use std::ops::Range;

use crate::track::SAMPLE_RATE;

/// 20 ms, short enough to see the pauses between words.
const STEP: usize = SAMPLE_RATE as usize / 50;
/// A chunk holds speech once this many steps are loud (100 ms). Clicks and key strokes are shorter.
const MIN_LOUD_STEPS: usize = 5;
/// Quieter than this (about -46 dBFS), a step is never speech.
const MIN_LEVEL: f32 = 0.005;
/// Speech stands out from the background noise by this factor (about 10 dB).
const ABOVE_NOISE: f32 = 3.0;
/// The background noise is the quietest level heard in this many chunks.
const NOISE_MEMORY: usize = 27;

/// Judges the chunks of one stream in order.
pub struct SpeechDetector {
    noise: VecDeque<f32>,
}

impl Default for SpeechDetector {
    /// Starts as in a silent room: until the real noise is known, sound counts as speech.
    fn default() -> Self {
        Self { noise: VecDeque::from([0.0]) }
    }
}

impl SpeechDetector {
    pub fn hears_speech(&mut self, chunk: &[f32]) -> bool {
        let mut levels: Vec<f32> = chunk
            .as_chunks::<STEP>()
            .0
            .iter()
            .map(|step| (step.iter().map(|s| s * s).sum::<f32>() / STEP as f32).sqrt())
            .collect();
        levels.sort_by(f32::total_cmp);
        let Some(quiet) = levels.get(levels.len() / 10) else { return false };
        self.noise.push_back(*quiet);
        if self.noise.len() > NOISE_MEMORY {
            self.noise.pop_front();
        }
        let noise = self.noise.iter().copied().fold(f32::INFINITY, f32::min);
        let threshold = MIN_LEVEL.max(ABOVE_NOISE * noise);
        levels.iter().filter(|level| **level > threshold).count() >= MIN_LOUD_STEPS
    }
}

/// The stretches of `samples` worth transcribing: chunks with speech and one chunk on either side,
/// which keeps soft beginnings and endings.
pub fn spoken_ranges(samples: &[f32], chunk: usize) -> Vec<Range<usize>> {
    let mut detector = SpeechDetector::default();
    let mut ranges: Vec<Range<usize>> = Vec::new();
    for (i, piece) in samples.chunks(chunk).enumerate() {
        if !detector.hears_speech(piece) {
            continue;
        }
        let start = i.saturating_sub(1) * chunk;
        let end = ((i + 2) * chunk).min(samples.len());
        match ranges.last_mut() {
            Some(last) if start <= last.end => last.end = end,
            _ => ranges.push(start..end),
        }
    }
    ranges
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECOND: usize = SAMPLE_RATE as usize;

    /// `level` of noise, with a louder tone in `talk`.
    fn audio(seconds: usize, level: f32, talk: Range<usize>) -> Vec<f32> {
        (0..seconds * SECOND)
            .map(|i| {
                let noise = if i % 2 == 0 { level } else { -level };
                let tone = (i as f32 * 0.1).sin() * 0.2;
                if talk.contains(&(i / SECOND)) { noise + tone } else { noise }
            })
            .collect()
    }

    #[test]
    fn only_the_talk_and_its_edges_are_kept() {
        for noise in [0.0, 0.001, 0.01] {
            let ranges = spoken_ranges(&audio(60, noise, 40..45), SECOND);
            assert_eq!(ranges.last(), Some(&(39 * SECOND..46 * SECOND)), "{noise}");
        }
    }

    #[test]
    fn a_click_is_not_speech() {
        let mut samples = vec![0.0; 10 * SECOND];
        samples[5 * SECOND..5 * SECOND + 400].fill(0.9);
        assert!(spoken_ranges(&samples, SECOND).is_empty());
    }

    #[test]
    fn talk_that_runs_to_the_end_is_kept_to_the_last_sample() {
        let samples = &audio(10, 0.001, 8..10)[..9 * SECOND + 700];
        assert_eq!(spoken_ranges(samples, SECOND).last(), Some(&(7 * SECOND..samples.len())));
    }
}
