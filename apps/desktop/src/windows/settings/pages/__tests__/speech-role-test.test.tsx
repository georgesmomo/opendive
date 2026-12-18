import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { pcmChunkFromInt16, type RoleTestResult } from '@opendive/core';
import { ModelsPage } from '../ModelsPage';
import { buildServices } from '../lib/services';
import { openai, setup } from './helpers';

const speechRoles = { stt: { providerId: 'openai', model: 'whisper-1', language: 'fr' }, tts: { providerId: 'openai', model: 'tts-1-hd', voice: 'nova' } } as never;

describe('Models page: speech role tests', () => {
  it('runs a real stt test through the voice hook and shows what was heard', async () => {
    const voiceRoleTest = vi.fn(async (): Promise<RoleTestResult> => ({ ok: true, latencyMs: 640, transcript: 'Hello world.' }));
    const h = setup({ settings: () => ({ providers: [openai()], roles: speechRoles }), voiceRoleTest });
    h.show(<ModelsPage />);
    await h.user.click(await screen.findByRole('button', { name: 'Speech to text - Test this model' }));
    expect(await screen.findByText(/Works \(640 ms\)\. Heard: "Hello world\."/)).toBeInTheDocument();
    expect(voiceRoleTest).toHaveBeenCalledWith('stt', expect.objectContaining({ providerId: 'openai', model: 'whisper-1' }));
  });

  it('runs a real tts test and shows the audio received', async () => {
    const voiceRoleTest = vi.fn(async (): Promise<RoleTestResult> => ({ ok: true, latencyMs: 900, audioBytes: 48_000, audioMs: 1000 }));
    const h = setup({ settings: () => ({ providers: [openai()], roles: speechRoles }), voiceRoleTest });
    h.show(<ModelsPage />);
    await h.user.click(await screen.findByRole('button', { name: 'Text to speech - Test this model' }));
    expect(await screen.findByText(/Works \(900 ms\)\. Audio received: 46\.9 KB, 1\.0 s\./)).toBeInTheDocument();
    expect(voiceRoleTest).toHaveBeenCalledWith('tts', expect.objectContaining({ providerId: 'openai', model: 'tts-1-hd' }));
  });

  it('shows the provider error readably', async () => {
    const voiceRoleTest = vi.fn(async (): Promise<RoleTestResult> => ({ ok: false, error: { code: 'invalid-key', message: 'OpenAI rejected the API key (HTTP 401).' } }));
    const h = setup({ settings: () => ({ providers: [openai()], roles: speechRoles }), voiceRoleTest });
    h.show(<ModelsPage />);
    await h.user.click(await screen.findByRole('button', { name: 'Text to speech - Test this model' }));
    expect(await screen.findByText(/The provider rejected the API key/)).toBeInTheDocument();
  });
});

describe('real services wiring of the speech role test', () => {
  it('tts: synthesises through the engine of the saved role and reports the audio, nothing is played', async () => {
    const h = setup({ settings: () => ({ providers: [], roles: { tts: { providerId: 'local', model: 'supertonic-3', voice: 'F1' } } as never }) });
    h.platform.audio.synthesizeImpl = async () => pcmChunkFromInt16(new Int16Array(2400).fill(50), 24000);
    const services = buildServices(h.platform);
    const r = await services.voiceRoleTest!('tts', { providerId: 'local', model: 'supertonic-3' });
    expect(r.ok).toBe(true);
    expect(r.audioBytes).toBeGreaterThan(0);
    expect(r.audioMs).toBeGreaterThan(0);
    expect(h.platform.audio.played).toHaveLength(0);
  });

  it('stt: transcribes the bundled sample with the local engine', async () => {
    const h = setup({ settings: () => ({ providers: [], roles: { stt: { providerId: 'local', model: 'whisper-base' } } as never }) });
    h.platform.audio.transcribeImpl = async () => ({ text: 'hello world' });
    const services = buildServices(h.platform);
    const r = await services.voiceRoleTest!('stt', { providerId: 'local', model: 'whisper-base' });
    expect(r).toMatchObject({ ok: true, transcript: 'hello world' });
  });

  it('a speech failure is reported, not thrown', async () => {
    const h = setup({ settings: () => ({ providers: [] }) });
    const r = await buildServices(h.platform).voiceRoleTest!('tts', { providerId: 'gone', model: 'x' });
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown-provider' } });
  });
});
