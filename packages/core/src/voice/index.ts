/** Voice layer: engines, controller, chunker, wake phrase, policies, realtime adapter interface. */
export { createVoiceController } from './controller';
export type { VoiceControllerApi, VoiceControllerDeps, VoiceControllerOptions } from './controller';
export {
  createSttEngine,
  createTtsEngine,
  DEFAULT_LOCAL_STT_MODEL,
  DEFAULT_LOCAL_TTS_MODEL,
  DeepgramSttEngine,
  ElevenLabsTtsEngine,
  LOCAL_PROVIDER_ID,
  LocalSttEngine,
  LocalTtsEngine,
  OpenAiSttEngine,
  OpenAiTtsEngine,
  iso639,
  sttResponseFormat,
} from './engines';
export type { VoiceEngineDeps } from './engines';
export { SentenceChunker, speakableText, splitSentences } from './chunker';
export type { ChunkerOptions } from './chunker';
export { foldText, levenshtein, matchWakePhrase, normalizeText, wakeTolerance } from './wake';
export {
  commandKey, commandKeys, isPhrase, unicodePattern, isResumeCommand, isStopCommand, noisePatterns, phraseKey, registeredVoicePhraseLanguages, registerVoicePhrases,
} from './phrases';
export type { VoicePhraseFile, VoicePhraseKind } from './phrases';
export type { WakeMatch } from './wake';
export {
  languageOption, resolveVoiceLanguage, shouldSpeakResponse, SPEECH_LANGUAGES, systemSpeechLanguage, VOICE_LANGUAGE_AUTO, VOICE_LANGUAGE_SYSTEM,
  VOICE_LANGUAGE_UI,
} from './policy';
export { analyseSpeech, isLikelyHallucination, LOW_LEVEL_DBFS, normaliseSpeech, speechGainDb } from './speech';
export type { SpeechAnalysis } from './speech';
export {
  busyIsolation,
  DEFAULT_ISOLATION,
  focusNearVoice,
  GATE,
  gateUtterance,
  isClearSentence,
  isMuteCommand,
  isSteerSentence,
  isNoiseTranscript,
  ISOLATION_LEVELS,
  NearVoiceTracker,
  resolveIsolation,
  taskCommand,
  taskCommandIn,
} from './isolation';
export type { GateParams, GateResult, TaskCommand } from './isolation';
export { JUDGE, judgeUtterance, UserVoiceRange } from './judge';
export type { JudgeContext, JudgeParams, JudgeResult, VoiceRangeInfo } from './judge';
export { captureErrorCode, VoiceError, voiceErrorCode } from './errors';
export { matchesSttSample, sttTestSample, testSpeechRole, TTS_TEST_PHRASE } from './role-test';
export type { SpeechRole, SpeechRoleTestOptions } from './role-test';
export { createRealtimeEngine, isRealtimeSupported, RealtimeNotImplementedError } from './realtime';
export type { RealtimeEngine, RealtimeEvent, RealtimeSession, RealtimeTool } from './realtime';
export * from './pcm';
