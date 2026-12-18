/**
 * GNOME Wayland journey (simulated variant): the scripted model of e2e/wayland/task.sh (clicks ALPHA
 * and BETA, types an accented sentence in the native Wayland target), but the profile is NOT seeded:
 * the user configures the provider in the onboarding UI first. The first step "thinks" 3 s so the
 * user's hand can move right after Send.
 */
import base from './handler';
import { currentTask, type Scenario } from '../lib/util';

const scenario: Scenario = {
  seed: false,
  handler: (req) => {
    const turn = base.handler(req);
    if (turn && currentTask(req).results === 0) return { ...turn, delayMs: 3000 };
    return turn;
  },
};
export default scenario;
