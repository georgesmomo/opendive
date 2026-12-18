/**
 * Realtime (speech-to-speech) engine adapter interface. NOT IMPLEMENTED yet: the pipeline engine
 * is the supported path; `createRealtimeEngine` throws `RealtimeNotImplementedError` so the UI can
 * grey the option (`isRealtimeSupported()` returns false).
 *
 * Mapping notes:
 * - OpenAI Realtime (WebSocket `wss://api.openai.com/v1/realtime?model=…`): `connect` → `session.update`
 *   {instructions, tools (function schemas), voice, input_audio_format pcm16 24 kHz, turn_detection server_vad};
 *   `sendAudio` → `input_audio_buffer.append` (base64 PCM16); `input_audio_buffer.speech_started` → `speech-started`
 *   (client then calls `interrupt` = `response.cancel` + `conversation.item.truncate`); `response.output_audio.delta`
 *   → `audio`; `…audio_transcript.delta/done` and `conversation.item.input_audio_transcription.completed` → `transcript`;
 *   `response.function_call_arguments.done` → `tool-call`; `sendToolResult` → `conversation.item.create`
 *   {type: function_call_output} + `response.create`; `response.done` → `response-done`.
 * - Gemini Live (WebSocket `BidiGenerateContent`): `connect` → `setup` {model, systemInstruction, tools:
 *   [{functionDeclarations}], generationConfig.responseModalities ['AUDIO'], speechConfig}; `sendAudio` →
 *   `realtimeInput.audio` (PCM16 16 kHz); `serverContent.modelTurn.parts[].inlineData` (PCM16 24 kHz) → `audio`;
 *   `serverContent.interrupted` → `speech-started`; input/outputTranscription → `transcript`; `toolCall.functionCalls`
 *   → `tool-call`; `sendToolResult` → `toolResponse.functionResponses`; `serverContent.turnComplete` → `response-done`.
 * Tools are the agent's own tools; the controller executes tool calls through the agent session.
 */
import type { PcmChunk, Unsubscribe } from '../contracts/platform';
import type { ModelBinding } from '../contracts/settings';

export interface RealtimeTool {
  name: string;
  description: string;
  /** JSON schema of the arguments. */
  parameters: Record<string, unknown>;
}

export type RealtimeEvent =
  | { type: 'audio'; chunk: PcmChunk }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; final: boolean }
  | { type: 'tool-call'; id: string; name: string; args: unknown }
  | { type: 'speech-started' }
  | { type: 'response-done' }
  | { type: 'error'; message: string };

export interface RealtimeSession {
  sendAudio(chunk: PcmChunk): void;
  sendText(text: string): void;
  sendToolResult(id: string, output: unknown): void;
  /** Cancel the current response (barge-in). */
  interrupt(): void;
  close(): Promise<void>;
  on(cb: (e: RealtimeEvent) => void): Unsubscribe;
}

export interface RealtimeEngine {
  readonly id: string;
  connect(opts: { instructions: string; tools: RealtimeTool[]; voice?: string; language?: string }): Promise<RealtimeSession>;
}

export class RealtimeNotImplementedError extends Error {
  constructor() {
    super('The realtime voice engine is not available yet. Use the pipeline engine (Settings → Voice → Engine).');
    this.name = 'RealtimeNotImplementedError';
  }
}

export function isRealtimeSupported(): boolean {
  return false;
}

export function createRealtimeEngine(_binding: ModelBinding | null): RealtimeEngine {
  void _binding;
  throw new RealtimeNotImplementedError();
}
