//! Offline speech-to-text: multilingual Whisper (int8) through sherpa-onnx.

use crate::models::{Engine, ModelManager};
use crate::pcm::{SPEECH_RATE, dbfs, resample, rms};
use crate::types::{AudioError, Result, TranscribeResult};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// Caches one recognizer per model (loading takes 0.2–2 s).
pub struct LocalStt {
    recognizers: Mutex<HashMap<String, Arc<sherpa_onnx::OfflineRecognizer>>>,
    num_threads: i32,
}

/// Language option → (language, candidates). "auto"/"" → detect; "fr-FR" → "fr";
/// "fr,en" → detect among fr and en.
pub fn parse_language(lang: Option<&str>) -> (Option<String>, Option<String>) {
    let l = lang.map(str::trim).unwrap_or("");
    if l.is_empty() || l.eq_ignore_ascii_case("auto") {
        return (None, None);
    }
    let base = |s: &str| {
        s.trim()
            .split(['-', '_'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    if l.contains(',') {
        let c: Vec<String> = l.split(',').map(base).filter(|s| !s.is_empty()).collect();
        return (None, Some(c.join(",")));
    }
    (Some(base(l)), None)
}

/// Whisper's well-known hallucinations on silence / noise (subtitle credits…).
fn is_hallucination(text: &str) -> bool {
    let t = text.to_lowercase();
    const PATTERNS: &[&str] = &[
        "amara.org",
        "sous-titres réalisés",
        "sous-titrage st",
        "sous-titrage société radio-canada",
        "sous-titres fait par",
        "merci d'avoir regardé",
        "thanks for watching",
        "thank you for watching",
        "subtitles by",
        "please subscribe",
    ];
    PATTERNS.iter().any(|p| t.contains(p))
}

impl LocalStt {
    pub fn new(num_threads: i32) -> Self {
        LocalStt {
            recognizers: Mutex::new(HashMap::new()),
            num_threads,
        }
    }

    fn recognizer(
        &self,
        models: &ModelManager,
        model: &str,
    ) -> Result<Arc<sherpa_onnx::OfflineRecognizer>> {
        if let Some(r) = self.recognizers.lock().unwrap().get(model) {
            return Ok(r.clone());
        }
        let spec = models.spec(model)?;
        if spec.engine != Engine::Whisper {
            return Err(AudioError::Engine(format!(
                "\"{model}\" is not a speech-to-text model"
            )));
        }
        let dir = models.require(model)?;
        let p = |n: &str| Some(dir.join(n).to_string_lossy().into_owned());
        let mut cfg = sherpa_onnx::OfflineRecognizerConfig::default();
        cfg.model_config.whisper = sherpa_onnx::OfflineWhisperModelConfig {
            encoder: p("encoder.int8.onnx"),
            decoder: p("decoder.int8.onnx"),
            language: Some(String::new()),
            task: Some("transcribe".into()),
            tail_paddings: -1,
            ..Default::default()
        };
        cfg.model_config.tokens = p("tokens.txt");
        cfg.model_config.num_threads = self.num_threads;
        cfg.model_config.provider = Some("cpu".into());
        cfg.decoding_method = Some("greedy_search".into());
        let r = sherpa_onnx::OfflineRecognizer::create(&cfg)
            .ok_or_else(|| AudioError::Engine(format!("could not load the Whisper model \"{model}\" (corrupted? delete and re-download it)")))?;
        let r = Arc::new(r);
        self.recognizers
            .lock()
            .unwrap()
            .insert(model.to_string(), r.clone());
        Ok(r)
    }

    /// Loads a model ahead of time (avoids the first-utterance delay).
    pub fn preload(&self, models: &ModelManager, model: &str) -> Result<()> {
        self.recognizer(models, model).map(|_| ())
    }

    pub fn unload(&self, model: &str) {
        self.recognizers.lock().unwrap().remove(model);
    }

    /// BLOCKS: model load on first use + decoding (≈ RTF × audio duration).
    pub fn transcribe(
        &self,
        models: &ModelManager,
        model: &str,
        samples: &[f32],
        rate: u32,
        language: Option<&str>,
    ) -> Result<TranscribeResult> {
        let rec = self.recognizer(models, model)?;
        let audio = if rate == SPEECH_RATE {
            samples.to_vec()
        } else {
            resample(samples, rate, SPEECH_RATE)
        };
        // Silence → nothing (Whisper would hallucinate).
        if audio.len() < (SPEECH_RATE / 10) as usize || dbfs(rms(&audio)) < -55.0 {
            return Ok(TranscribeResult {
                text: String::new(),
                language: None,
            });
        }
        let (lang, candidates) = parse_language(language);
        // Whisper sees at most 30 s at a time.
        let max = 28 * SPEECH_RATE as usize;
        let mut texts = Vec::new();
        let mut detected: Option<String> = None;
        for part in audio.chunks(max) {
            let stream = rec.create_stream();
            if let Some(l) = &lang {
                stream.set_option("language", l);
            } else if let Some(c) = &candidates {
                stream.set_option("language_candidates", c);
            }
            stream.accept_waveform(SPEECH_RATE as i32, part);
            rec.decode(&stream);
            let r = stream
                .get_result()
                .ok_or_else(|| AudioError::Engine("Whisper returned no result".into()))?;
            let text = r.text.trim().to_string();
            if detected.is_none() {
                let l = r
                    .lang
                    .trim_matches(|c| c == '<' || c == '>' || c == '|')
                    .to_string();
                if !l.is_empty() {
                    detected = Some(l);
                }
            }
            if !text.is_empty() && !is_hallucination(&text) {
                texts.push(text);
            }
        }
        Ok(TranscribeResult {
            text: texts.join(" "),
            language: detected.or(lang),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_option_parsing() {
        assert_eq!(parse_language(None), (None, None));
        assert_eq!(parse_language(Some("auto")), (None, None));
        assert_eq!(parse_language(Some("fr-FR")), (Some("fr".into()), None));
        assert_eq!(parse_language(Some("EN")), (Some("en".into()), None));
        assert_eq!(
            parse_language(Some("fr, en-US")),
            (None, Some("fr,en".into()))
        );
    }

    #[test]
    fn hallucination_filter() {
        assert!(is_hallucination(
            "Sous-titres réalisés par la communauté d'Amara.org"
        ));
        assert!(!is_hallucination("Ouvre Firefox"));
    }
}
