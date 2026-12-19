import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '@opendive/core';
import i18n from '@/i18n';
import { localizeAgentError } from './model-issues';

const refusal: AgentEvent = {
  type: 'error',
  recoverable: false,
  code: 'role.incompatible',
  message: 'The orchestrator model gpt-realtime-mini-2025-12-15 (OpenAI) is a realtime speech-to-speech model and cannot answer chat requests. Use gpt-6.1-terra instead.',
  params: { role: 'orchestrator', model: 'gpt-realtime-mini-2025-12-15', provider: 'OpenAI', reason: 'realtime-only', suggestion: 'gpt-6.1-terra' },
};
const text = (e: AgentEvent) => (e.type === 'error' ? e.message : '');

afterEach(() => i18n.changeLanguage('en'));

describe('role refusal: one explanation, not two', () => {
  it('the error card is short and points to the banner, in English', async () => {
    await i18n.changeLanguage('en');
    const m = text(localizeAgentError(refusal));
    expect(m).toBe('Task not started: the orchestrator model gpt-realtime-mini-2025-12-15 cannot be used here. See the notice above the message box to fix it in one click.');
    // None of the banner's explanation is repeated.
    expect(m).not.toMatch(/realtime speech-to-speech|Use gpt-6\.1-terra|Settings → Models/);
  });

  it('and in French', async () => {
    await i18n.changeLanguage('fr');
    const m = text(localizeAgentError(refusal));
    expect(m).toBe('Tâche non lancée : le modèle d’orchestration gpt-realtime-mini-2025-12-15 ne peut pas être utilisé ici. Corrigez-le en un clic avec l’avis au-dessus de la zone de saisie.');
    expect(m).not.toMatch(/temps réel|Utilisez plutôt/);
  });

  it('other coded errors are still translated in full, and uncoded ones untouched', async () => {
    await i18n.changeLanguage('fr');
    const quota = text(localizeAgentError({ type: 'error', recoverable: true, code: 'llm.quota', message: 'quota', params: { provider: 'OpenAI' } }));
    expect(quota).toMatch(/^OpenAI : le compte n’a plus de crédit/);
    const plain: AgentEvent = { type: 'error', recoverable: true, message: 'Boom' };
    expect(localizeAgentError(plain)).toBe(plain);
  });
});

describe('one translatable sentence per case (no fragments spliced together)', () => {
  it('a provider error without a provider name uses its own sentence, in every shipped language', async () => {
    for (const lng of ['en', 'fr', 'de', 'ru', 'ja', 'ar']) {
      await i18n.changeLanguage(lng);
      const m = text(localizeAgentError({ type: 'error', recoverable: true, code: 'llm.timeout', message: 'x', params: {} }));
      expect(m, lng).toBe(i18n.t('panel:errors.llm.timeout_unnamed'));
      expect(m, lng).not.toMatch(/\{\{|undefined/);
    }
    await i18n.changeLanguage('en');
    expect(text(localizeAgentError({ type: 'error', recoverable: true, code: 'llm.timeout', message: 'x', params: {} }))).toBe('The provider did not answer in time. Try again.');
    expect(text(localizeAgentError({ type: 'error', recoverable: true, code: 'llm.timeout', message: 'x', params: { provider: 'OpenAI' } }))).toBe('OpenAI did not answer in time. Try again.');
  });

  it('the model-issue explanation: role, reason and fix are whole sentences', async () => {
    const { describeModelIssue } = await import('./model-issues');
    const issue = { role: 'vision', reason: 'no-vision', binding: { providerId: 'p', model: 'tiny-1' }, providerLabel: 'Acme', suggestion: { providerId: 'p', model: 'big-2' } } as unknown as Parameters<typeof describeModelIssue>[0];
    await i18n.changeLanguage('en');
    expect(describeModelIssue(issue)).toBe('The vision model is tiny-1 (Acme). This model cannot read images. Use big-2 instead: click “Fix” or go to Settings → Models.');
    await i18n.changeLanguage('fr');
    expect(describeModelIssue(issue)).toBe('Le modèle de vision est tiny-1 (Acme). Ce modèle ne sait pas lire les images. Utilisez plutôt big-2 : cliquez sur « Corriger » ou allez dans Réglages → Modèles.');
  });
});

describe('safety refusals and rejected keys are shown in the user language', () => {
  const reason = (e: AgentEvent) => (e.type === 'blocked' ? e.reason : '');
  it('a blocked app (seen in the real app in English with a French UI)', async () => {
    await i18n.changeLanguage('fr');
    const e: AgentEvent = { type: 'blocked', reason: 'The app "gnome-calculator" is on the user\'s block list. Do not act in it.' };
    expect(reason(localizeAgentError(e))).toBe('« gnome-calculator » fait partie des applications bloquées : l’agent n’y touche pas. Vous pouvez changer cette liste dans Réglages → Sécurité.');
    const other: AgentEvent = { type: 'blocked', reason: 'Something new' };
    expect(localizeAgentError(other)).toBe(other);
  });
  it('a budget cap and a stuck model (seen in English in the French UI during the feature audit)', async () => {
    await i18n.changeLanguage('fr');
    const budget: AgentEvent = { type: 'blocked', reason: 'Session budget reached ($0.6750 of $0.50).' };
    // amounts in the interface language's number format (French decimal comma)
    expect(reason(localizeAgentError(budget))).toMatch(/^Plafond de dépense de la session atteint \(0,68 \$ sur 0,50 \$\)/);
    const loop: AgentEvent = { type: 'error', message: 'The model kept repeating a failing action (Press shift); task stopped.', recoverable: true, code: 'loop.failure', params: { what: 'Press shift' } };
    const m = localizeAgentError(loop);
    expect(m.type === 'error' && m.message).toMatch(/^Le modèle répétait une action qui échoue \(Press shift\)/);
  });
  it('a rejected key stays short (no masked key or URL from the provider)', async () => {
    await i18n.changeLanguage('fr');
    const e: AgentEvent = {
      type: 'error', recoverable: false, code: 'llm.invalid-key', message: 'x',
      params: { provider: 'OpenAI', status: '401', detail: 'Incorrect API key provided: sk-proxy****6789. You can find your API key at https://platform.openai.com/account/api-keys.' },
    };
    const m = text(localizeAgentError(e));
    expect(m).toMatch(/^OpenAI a refusé la clé d’API \(HTTP 401\)/);
    expect(m).not.toContain('sk-proxy');
  });
});
