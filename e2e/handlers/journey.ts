/**
 * Scenario 11 (simulated variant): the user journey after a first launch. The profile is NOT seeded:
 * the user configures the provider through the onboarding UI (OpenAI-compatible, base URL = this mock).
 * Task 1 types two accented sentences into the focused text editor, task 2 (follow-up in the same
 * session) adds a third one, task 3 is a question answered without acting. A 2 s "think" on the first
 * step leaves time for the user's hand to move right after sending.
 */
import { call, currentTask, type Scenario } from '../lib/util';

export const SENTENCES = "L'été à Noël, ça a été très réussi. Où est passé le garçon ?";
export const THIRD = ' Merci beaucoup, à bientôt !';
export const ANSWER = 'Le document contient trois phrases.';

const scenario: Scenario = {
  seed: false,
  handler: (req) => {
    const t = currentTask(req);
    if (/combien|how many/i.test(t.text)) return { text: ANSWER };
    const followUp = /ajoute|add/i.test(t.text);
    if (t.results === 0) return { delayMs: 2000, text: followUp ? "J'ajoute la phrase." : "J'écris les deux phrases.", toolCalls: [call('type_text', { text: followUp ? THIRD : SENTENCES })] };
    return { toolCalls: [call('done', { summary: followUp ? 'Troisième phrase ajoutée.' : 'Les deux phrases sont écrites.' })] };
  },
};
export default scenario;
