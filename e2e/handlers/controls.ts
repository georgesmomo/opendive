/**
 * Scenario 14 (panel controls): one scripted "model" that answers differently according to a keyword in
 * the task, so a single app run can exercise every panel control (cards, buttons, keys) for real.
 *
 *   QUESTION  ask_user with two choices, then `done` quoting the answer the user gave
 *   CONFIRM   a sensitive press_key (needs the user's approval), then `done` saying approved / denied
 *   LENT      eight slow steps (2 s each) for Pause / Resume / Stop
 *   INTERMINABLE  forty slow steps (scenario 19: a task still running when "new conversation" is asked)
 *   ERREUR    HTTP 500 on the first call of the task, then `done` (the Retry button)
 *   OUTILS    every agent tool family once (observation, input, clipboard, windows, annotations…)
 *   TAPE      one plain type_text, then `done` (says whether it was refused / blocked)
 *   ETAPES    twelve `wait` steps, then `done` (step limit)
 *   default   a plain text answer + `done`
 */
import type { MockChatRequest } from '../../packages/core/test/support/mock-llm-server';
import { call, currentTask, messageTexts, type Scenario } from '../lib/util';

export const CLIP = 'Presse-papiers OK é à';
let errorsServed = 0;

/** The OUTILS sequence: one step per tool result already received. */
function toolsStep(req: MockChatRequest, results: number) {
  const steps = [
    () => call('screenshot', { reason: 'e2e' }),
    () => call('list_windows'),
    () => {
      // focus the text editor window from the list_windows result
      // "10485765 | app: gnome-text-editor | focused | title: …"
      const m = /(\d+) \| app: gnome-text-editor/.exec(req.lastToolResult ?? '');
      return call('focus_window', { window_id: m?.[1] ?? 'unknown' });
    },
    // the observation is the active window (the editor, 680x520): coordinates inside its text area
    () => call('click', { x: 300, y: 250 }),
    () => call('type_text', { text: 'ligne1' }),
    () => call('press_key', { combo: 'Return' }),
    () => call('type_text', { text: 'ligne2' }),
    () => call('click', { x: 300, y: 250, count: 2 }),
    () => call('write_clipboard', { text: CLIP }),
    () => call('read_clipboard'),
    () => call('scroll', { direction: 'down', amount: 2, x: 300, y: 250 }),
    () => call('move_mouse', { x: 350, y: 300 }),
    () => call('drag', { from_x: 200, from_y: 300, to_x: 400, to_y: 300 }),
    () => call('wait', { seconds: 1 }),
    () => call('annotate', { items: [{ shape: 'circle', x: 300, y: 250, label: 'Ici' }] }),
    () => call('clear_annotations'),
    () => call('open_app', { name: 'Text Editor' }),
  ];
  const s = steps[results];
  return s ? { toolCalls: [s()] } : { text: 'Tous les outils ont été utilisés.', toolCalls: [call('done', { summary: 'Outils exercés.' })] };
}

const scenario: Scenario = {
  settings: { general: { language: 'fr' } },
  handler: (req) => {
    const t = currentTask(req);
    // a primary model that is down (Settings › Modèles › repli)
    if (req.model === 'broken-model') return { error: { status: 503, message: 'model overloaded' } };
    // Settings › Modèles › "Tester ce modèle": the orchestrator probe asks for the `ping` tool
    if (req.toolNames.includes('ping')) return { toolCalls: [call('ping', { word: 'ok' })] };
    // CHER: big prompts, so a priced model id (gpt-5.4-mini) costs ~0.23 $ per call (budget caps)
    const usage = /CHER/.test(t.text) ? { promptTokens: 300_000, completionTokens: 40 } : { promptTokens: 1200, completionTokens: 40 };
    if (/QUESTION/.test(t.text)) {
      if (t.results === 0) return { usage, toolCalls: [call('ask_user', { question: 'Quelle couleur préférez-vous ?', choices: ['Rouge', 'Bleu'] })] };
      return { usage, text: `Vous avez répondu : ${t.lastResult}`, toolCalls: [call('done', { summary: `Réponse reçue : ${t.lastResult}` })] };
    }
    if (/CONFIRM/.test(t.text)) {
      if (t.results === 0) return { usage, toolCalls: [call('press_key', { combo: 'shift' }, 'delete')] };
      const denied = /denied|refus/i.test(t.lastResult);
      return { usage, toolCalls: [call('done', { summary: denied ? 'Action refusée par vous.' : 'Action autorisée et faite.' })] };
    }
    if (/INTERMINABLE/.test(t.text)) {
      // forty slow steps (~80 s): a task that is still running while the "new conversation" question is answered.
      // `wait` (not a key press): it works whichever window has the focus, and the clicks on the panel
      // that the scenario makes do not make the agent's actions "blocked" (it never acts on OpenDive's own windows).
      if (t.results < 40) return { usage, delayMs: 1500, toolCalls: [call('wait', { seconds: 0.5 + t.results / 100 })] };
      return { usage, toolCalls: [call('done', { summary: 'Quarante étapes lentes faites.' })] };
    }
    if (/LENT/.test(t.text)) {
      if (t.results < 8) return { usage, delayMs: 2000, toolCalls: [call('press_key', { combo: 'shift' })] };
      return { usage, toolCalls: [call('done', { summary: 'Huit étapes lentes faites.' })] };
    }
    if (/ERREUR/.test(t.text)) {
      // fail (with the SDK's own retries) until the user clicks "Réessayer", which sends the task again
      const asked = messageTexts(req).filter((m) => m.role === 'user' && m.text.includes('ERREUR')).length;
      if (asked < 2 && errorsServed < 3) {
        errorsServed++;
        return { error: { status: 500, message: 'backend exploded' } };
      }
      return { usage, text: 'Ça marche maintenant.', toolCalls: [call('done', { summary: 'Récupéré après l’erreur.' })] };
    }
    if (/OUTILS/.test(t.text)) return { usage, ...toolsStep(req, t.results) };
    if (/\bTAPE\b/.test(t.text)) {
      // one ordinary (not sensitive) action, then done: for the confirmation level / app lists / budget
      if (t.results === 0) return { usage, toolCalls: [call('type_text', { text: 'abc' })] };
      return { usage, toolCalls: [call('done', { summary: /denied|refus|blocked|bloqu|not allowed|block list/i.test(t.lastResult) ? 'Action non faite.' : 'Texte tapé.' })] };
    }
    if (/ETAPES/.test(t.text)) {
      // many cheap steps: for the step limit (Settings › Sécurité › Étapes max)
      if (t.results < 12) return { usage, toolCalls: [call('wait', { seconds: 0.2 })] };
      return { usage, toolCalls: [call('done', { summary: 'Douze étapes faites.' })] };
    }
    return { usage, text: 'Bonjour, je suis le modèle simulé.', toolCalls: [call('done', { summary: 'Réponse simple.' })] };
  },
};
export default scenario;
