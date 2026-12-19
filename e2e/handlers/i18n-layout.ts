/**
 * Scenario 21 (layout in other languages): the interface in a pseudo-locale (E2E_UI_LANGUAGE, default
 * en-XA = every string ~40 % longer), an answer that mixes the scripts of the target languages (the
 * fonts must show every one of them, no empty boxes) and a short task with steps.
 */
import { call, currentTask, type Scenario } from '../lib/util';

const MIXED =
  'Done. Latin: Café ñ ü — Кириллица: Готово, задача выполнена. — 中文：任务已完成。 — 日本語：完了しました。 — 한국어: 작업을 완료했습니다. — العربية: اكتملت المهمة بنجاح. — हिन्दी: कार्य पूरा हुआ। — 12 345,67 €';

const scenario: Scenario = {
  settings: { general: { language: process.env.E2E_UI_LANGUAGE ?? 'en-XA', languageSet: true } },
  handler: (req) => {
    const task = currentTask(req);
    if (task.results === 0) return { toolCalls: [call('wait', { seconds: 0.2 })] };
    if (task.results === 1) return { toolCalls: [call('wait', { seconds: 0.2 })] };
    return { text: MIXED, toolCalls: [call('done', { summary: MIXED })] };
  },
};
export default scenario;
