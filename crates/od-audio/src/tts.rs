//! Offline text-to-speech through sherpa-onnx.
//!
//! Engine: Supertonic 3 (31 languages including English and French, own text front-end).
//!
//! Why not Kokoro / Piper: sherpa-onnx ≥ 2.0 removed espeak-ng (GPL) and piper-phonemize, so
//! those models only work through per-language lexicons. Kokoro v1.0 with its English lexicon
//! skips out-of-vocabulary words (measured: "opens" dropped) and ran at RTF ≈ 1.6 on the
//! reference laptop; French has no lexicon at all. Supertonic needs no phonemizer, covers
//! English and French, and runs at RTF ≈ 0.25.

use crate::models::{Engine, ModelManager};
use crate::types::{AudioError, Result, SynthesizeOptions};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

pub struct LocalTts {
    engines: Mutex<HashMap<String, Arc<sherpa_onnx::OfflineTts>>>,
    num_threads: i32,
}

/// Supertonic language codes.
pub const SUPERTONIC_LANGS: &[&str] = &[
    "en", "ko", "ja", "ar", "bg", "cs", "da", "de", "el", "es", "et", "fi", "fr", "hi", "hr", "hu",
    "id", "it", "lt", "lv", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "tr", "uk", "vi",
];

/// Supertonic voices, in sid order (voice.bin is built from sorted file names).
pub const SUPERTONIC_VOICES: &[&str] =
    &["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"];

/// Cheap language guess for TTS when the caller does not say (stop-word counts + diacritics).
/// Returns an ISO-639-1 code among en/fr/es/de/it/pt (default "en").
pub fn guess_language(text: &str) -> &'static str {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphabetic() && c != '\'')
        .filter(|w| !w.is_empty())
        .collect();
    const SETS: &[(&str, &[&str])] = &[
        (
            "en",
            &[
                "the", "and", "is", "you", "to", "of", "it", "that", "this", "with", "for", "are",
                "i", "on", "what", "be", "can", "have", "will", "your",
            ],
        ),
        (
            "fr",
            &[
                "le", "la", "les", "et", "est", "un", "une", "des", "je", "vous", "tu", "de", "du",
                "que", "qui", "pour", "pas", "sur", "dans", "il", "c'est", "j'ai", "ce", "avec",
                "ouvre", "merci", "bonjour",
            ],
        ),
        (
            "es",
            &[
                "el", "los", "las", "y", "es", "una", "que", "por", "para", "con", "no", "se",
                "lo", "del", "está", "hola", "gracias",
            ],
        ),
        (
            "de",
            &[
                "der", "die", "das", "und", "ist", "ein", "eine", "ich", "nicht", "mit", "zu",
                "den", "sie", "auf", "für", "danke",
            ],
        ),
        (
            "it",
            &[
                "il", "lo", "gli", "e", "è", "una", "che", "per", "non", "con", "sono", "della",
                "grazie", "ciao",
            ],
        ),
        (
            "pt",
            &[
                "o", "os", "as", "e", "é", "um", "uma", "que", "não", "com", "para", "por",
                "obrigado", "olá", "você",
            ],
        ),
    ];
    let mut best = ("en", 0.0f32);
    for (lang, set) in SETS {
        let mut score = words.iter().filter(|w| set.contains(w)).count() as f32;
        if *lang == "fr" {
            score += lower.chars().filter(|c| "éèêàùçôîœ".contains(*c)).count() as f32 * 0.5;
        }
        if *lang == "de" {
            score += lower.chars().filter(|c| "äöüß".contains(*c)).count() as f32 * 0.5;
        }
        if *lang == "es" {
            score += lower.chars().filter(|c| "ñ¿¡".contains(*c)).count() as f32 * 0.7;
        }
        if score > best.1 {
            best = (lang, score);
        }
    }
    best.0
}

fn path_str(dir: &Path, name: &str) -> Option<String> {
    Some(dir.join(name).to_string_lossy().into_owned())
}

impl LocalTts {
    pub fn new(num_threads: i32) -> Self {
        LocalTts {
            engines: Mutex::new(HashMap::new()),
            num_threads,
        }
    }

    fn engine(
        &self,
        models: &ModelManager,
        model: &str,
    ) -> Result<(Arc<sherpa_onnx::OfflineTts>, Engine)> {
        let spec = models.spec(model)?;
        let kind = spec.engine.clone();
        if let Some(e) = self.engines.lock().unwrap().get(model) {
            return Ok((e.clone(), kind));
        }
        let dir = models.require(model)?;
        let mut cfg = sherpa_onnx::OfflineTtsConfig::default();
        match kind {
            Engine::Supertonic => {
                cfg.model.supertonic = sherpa_onnx::OfflineTtsSupertonicModelConfig {
                    duration_predictor: path_str(&dir, "duration_predictor.int8.onnx"),
                    text_encoder: path_str(&dir, "text_encoder.int8.onnx"),
                    vector_estimator: path_str(&dir, "vector_estimator.int8.onnx"),
                    vocoder: path_str(&dir, "vocoder.int8.onnx"),
                    tts_json: path_str(&dir, "tts.json"),
                    unicode_indexer: path_str(&dir, "unicode_indexer.bin"),
                    voice_style: path_str(&dir, "voice.bin"),
                };
            }
            _ => {
                return Err(AudioError::Engine(format!(
                    "\"{model}\" is not a text-to-speech model"
                )));
            }
        }
        cfg.model.num_threads = self.num_threads;
        cfg.model.provider = Some("cpu".into());
        cfg.max_num_sentences = 1;
        let tts = sherpa_onnx::OfflineTts::create(&cfg).ok_or_else(|| {
            AudioError::Engine(format!(
                "could not load the voice model \"{model}\" (corrupted? delete and re-download it)"
            ))
        })?;
        let tts = Arc::new(tts);
        self.engines
            .lock()
            .unwrap()
            .insert(model.to_string(), tts.clone());
        Ok((tts, kind))
    }

    pub fn preload(&self, models: &ModelManager, model: &str) -> Result<()> {
        self.engine(models, model).map(|_| ())
    }

    pub fn unload(&self, model: &str) {
        self.engines.lock().unwrap().remove(model);
    }

    /// Voices offered by a TTS model (for the settings UI).
    pub fn voices(models: &ModelManager, model: &str) -> Result<Vec<String>> {
        Ok(match models.spec(model)?.engine {
            Engine::Supertonic => SUPERTONIC_VOICES.iter().map(|s| s.to_string()).collect(),
            _ => vec![],
        })
    }

    /// BLOCKS: model load on first use + synthesis (≈ RTF × speech duration). Returns mono
    /// f32 samples and their rate (44.1 kHz for Supertonic).
    pub fn synthesize(
        &self,
        models: &ModelManager,
        model: &str,
        text: &str,
        opts: &SynthesizeOptions,
    ) -> Result<(Vec<f32>, u32)> {
        let text = text.trim();
        if text.is_empty() {
            return Ok((Vec::new(), 16000));
        }
        let (tts, kind) = self.engine(models, model)?;
        let speed = opts.speed.unwrap_or(1.0).clamp(0.5, 2.0);
        let voice = opts
            .voice
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty());
        let mut gcfg = sherpa_onnx::GenerationConfig {
            speed,
            ..Default::default()
        };
        match kind {
            Engine::Supertonic => {
                let lang = opts
                    .language
                    .as_deref()
                    .map(|l| {
                        l.split(['-', '_'])
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                    })
                    .filter(|l| !l.is_empty() && l != "auto")
                    .unwrap_or_else(|| guess_language(text).to_string());
                let lang = if SUPERTONIC_LANGS.contains(&lang.as_str()) {
                    lang
                } else {
                    "en".to_string()
                };
                gcfg.sid = match voice {
                    None => 0,
                    Some(v) => SUPERTONIC_VOICES
                        .iter()
                        .position(|n| n.eq_ignore_ascii_case(v))
                        .map(|i| i as i32)
                        .or_else(|| v.parse().ok())
                        .ok_or_else(|| {
                            AudioError::InvalidInput(format!(
                                "unknown voice \"{v}\" (use F1–F5 or M1–M5)"
                            ))
                        })?,
                };
                gcfg.num_steps = 5;
                let mut extra = HashMap::new();
                extra.insert("lang".to_string(), serde_json::json!(lang));
                gcfg.extra = Some(extra);
            }
            _ => unreachable!(),
        }
        let audio = tts
            .generate_with_config(text, &gcfg, None::<fn(&[f32], f32) -> bool>)
            .ok_or_else(|| AudioError::Engine("speech synthesis failed".into()))?;
        Ok((audio.samples().to_vec(), audio.sample_rate() as u32))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_guess() {
        assert_eq!(
            guess_language("Open the browser and search for the weather."),
            "en"
        );
        assert_eq!(
            guess_language("Ouvre le navigateur et cherche la météo."),
            "fr"
        );
        assert_eq!(guess_language("J'ai trouvé trois résultats."), "fr");
        assert_eq!(guess_language("¿Dónde está el archivo?"), "es");
        assert_eq!(guess_language("12345"), "en");
    }
}
