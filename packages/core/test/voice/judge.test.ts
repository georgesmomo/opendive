import { describe, expect, it } from 'vitest';
import type { SegmentStats } from '../../src/contracts/platform';
import { gateUtterance, JUDGE, judgeUtterance, NearVoiceTracker, UserVoiceRange } from '../../src/voice/index';

const st = (voicedMs: number, voiceDbfs: number, noiseDbfs: number, snrDb: number, voiceProb: number): SegmentStats => ({ isolation: 'strict', voicedMs, voiceDbfs, noiseDbfs, snrDb, voiceProb, denoised: false });

/**
 * The user's own session, 18/12/2026 22:03–22:10 UTC, laptop microphone, "Passer à la voix",
 * isolation strict (opendive.log: `od-audio: utterance … near voice … at … over …, snr …, voice
 * prob …`). Every one of these is the user talking (no TV, nobody else in the room). `t` = end of
 * the utterance (s from 22:00), `ms` = its duration; `rejected` = what 0.3.0 did with it.
 */
const LOG: Array<{ t: number; ms: number; s: SegmentStats; rejected?: string }> = [
  { t: 241.761, ms: 1840, s: st(690, -15.9, -51.2, 57.6, 1) },
  { t: 258.736, ms: 4150, s: st(2280, -19.8, -35.5, 24.0, 0.99) },
  { t: 260.357, ms: 1510, s: st(570, -19.5, -46.8, 46.5, 0.99) },
  { t: 285.364, ms: 2200, s: st(1410, -18.2, -45.6, 47.5, 0.99) },
  { t: 294.09, ms: 1000, s: st(150, -22.2, -43.4, 34.7, 0.96), rejected: 'short 150 < 180 (during a task)' },
  { t: 299.917, ms: 2920, s: st(1770, -16.5, -46.3, 52.5, 0.99) },
  { t: 319.86, ms: 2800, s: st(1740, -16.6, -49.9, 46.4, 0.99) },
  { t: 356.681, ms: 3880, s: st(2610, -14.2, -41.4, 50.1, 0.99) },
  { t: 364.457, ms: 1720, s: st(150, -20.7, -45.5, 44.5, 0.85), rejected: 'short 150 < 180 (during a task)' },
  { t: 373.45, ms: 4690, s: st(2970, -15.9, -50.0, 50.0, 1) },
  { t: 383.455, ms: 8380, s: st(4110, -16.3, -50.4, 51.0, 0.99) },
  { t: 438.925, ms: 2080, s: st(540, -30.1, -45.0, 37.6, 0.94), rejected: 'far 13 dB under -17.1' },
  { t: 468.384, ms: 14920, s: st(7650, -17.6, -46.6, 49.4, 0.98) },
  { t: 474.592, ms: 1510, s: st(210, -21.0, -48.7, 61.4, 0.99) },
  { t: 494.349, ms: 2170, s: st(360, -29.7, -49.3, 49.9, 0.99), rejected: 'far 11.2 dB under -18.5' },
  { t: 496.779, ms: 1960, s: st(360, -26.2, -47.3, 47.5, 0.96) },
  { t: 501.371, ms: 3420, s: st(1110, -27.4, -49.4, 46.6, 0.99) },
  { t: 512.73, ms: 1690, s: st(450, -31.5, -44.6, 40.9, 0.92), rejected: 'far 11.5 dB under -20' },
  { t: 539.395, ms: 3700, s: st(2130, -16.9, -48.0, 51.7, 0.99) },
  { t: 581.031, ms: 1660, s: st(720, -15.2, -50.2, 60.4, 0.99) },
  // the six in a row, while the user simply repeated a request
  { t: 598.21, ms: 1360, s: st(390, -29.1, -50.1, 50.9, 0.95), rejected: 'far 11.6 dB under -17.5' },
  { t: 600.675, ms: 1120, s: st(270, -30.7, -48.5, 44.3, 0.99), rejected: 'short 270 < 360' },
  { t: 605.742, ms: 1150, s: st(240, -31.7, -50.0, 49.9, 0.97), rejected: 'short 240 < 360' },
  { t: 609.498, ms: 2740, s: st(930, -27.3, -48.6, 43.7, 0.99), rejected: 'far 9.6 dB under -17.7' },
  { t: 616.248, ms: 1030, s: st(180, -27.8, -48.8, 54.6, 0.99), rejected: 'short 180 < 360' },
  { t: 619.459, ms: 1150, s: st(270, -24.2, -46.7, 45.0, 0.93), rejected: 'short 270 < 360' },
  { t: 621.197, ms: 1740, s: st(660, -25.2, -48.9, 49.4, 0.94) },
];

/** Replays the log through the 0.3.1 decision as the controller does (accepted → learnt). */
function replay(level: 'strict' | 'standard' | 'max' = 'strict') {
  let clock = 0;
  const range = new UserVoiceRange(() => clock);
  let prevEnd = -Infinity;
  const out: Array<{ t: number; ok: boolean; doubt?: boolean; detail?: string }> = [];
  for (const u of LOG) {
    clock = u.t * 1000;
    const start = clock - u.ms;
    // the conversation mode was on the whole time (an answer spoken or a turn every few seconds)
    const g = judgeUtterance({ ...u.s, isolation: level }, level, range, { isolated: start - 500 - prevEnd >= 1200, engaged: true });
    if (g.ok) range.learn(u.s);
    else range.noteRejected(u.s, g);
    out.push({ t: u.t, ok: g.ok, ...(g.ok && g.doubt ? { doubt: true } : {}), ...(!g.ok ? { detail: g.detail } : {}) });
    prevEnd = clock;
  }
  return out;
}

describe("the user's own session of 18/12 (22:03–22:10 UTC), replayed", () => {
  it('0.3.0 rejected 11 of these 27 takes of the same person', () => {
    const tracker = new NearVoiceTracker(() => 0);
    let rejected = 0;
    // (0.3.0 judged with its prior −24 dBFS and its own tracker; the learnt level at each step is in the log)
    for (const u of LOG) {
      const g = gateUtterance(u.s, 'strict', tracker.level() ?? -24, { command: u.rejected?.includes('during a task') === true });
      if (g.ok) tracker.learn(u.s);
      else rejected++;
    }
    expect(rejected).toBeGreaterThanOrEqual(9);
    expect(LOG.filter((u) => u.rejected).length).toBe(11);
  });

  it('0.3.1 (strict, the default): every take passes, the six in a row included', () => {
    const r = replay('strict');
    const failed = r.filter((x) => !x.ok);
    expect(failed).toEqual([]);
    const six = r.filter((x) => x.t >= 598 && x.t < 620);
    expect(six).toHaveLength(6);
    expect(six.every((x) => x.ok)).toBe(true);
  });

  it('standard passes them all too; max (a very noisy place) keeps rejecting the softest ones', () => {
    expect(replay('standard').filter((x) => !x.ok)).toEqual([]);
    expect(replay('max').filter((x) => !x.ok).length).toBeGreaterThan(3);
  });
});

describe('near-voice decision (judge)', () => {
  const user = (db: number, o: Partial<SegmentStats> = {}) => ({ ...st(800, db, -50, 45, 0.97), ...o });

  it('levels are monotonic: each step up is stricter on every number', () => {
    const ls = ['light', 'standard', 'strict', 'max'] as const;
    for (let i = 1; i < ls.length; i++) {
      const a = JUDGE[ls[i - 1]!];
      const b = JUDGE[ls[i]!];
      expect(b.minVoicedMs).toBeGreaterThanOrEqual(a.minVoicedMs);
      expect(b.minSnrDb).toBeGreaterThan(a.minSnrDb);
      expect(b.minVoiceDbfs).toBeGreaterThan(a.minVoiceDbfs);
      expect(b.minVoiceProb).toBeGreaterThan(a.minVoiceProb);
      expect(b.belowTypicalDb).toBeLessThan(a.belowTypicalDb);
      expect(b.belowTypicalDb + b.doubtDb).toBeLessThan(a.belowTypicalDb + a.doubtDb);
    }
  });

  it('a voice 18 dB under the user is far; a TV talking on is never "alone"; a task runs without the doubt zone', () => {
    const range = new UserVoiceRange(() => 0);
    for (const db of [-17, -19, -21]) range.learn(user(db));
    // typical −19: plainly near down to −27, soft takes down to −33 (−30 while a task runs)
    expect(judgeUtterance(user(-26.5), 'strict', range)).toEqual({ ok: true });
    expect(judgeUtterance(user(-29), 'strict', range, { isolated: true, engaged: true, busy: true })).toMatchObject({ ok: true, doubt: true });
    expect(judgeUtterance(user(-33), 'strict', range, { isolated: true, engaged: true })).toMatchObject({ ok: true, doubt: true });
    expect(judgeUtterance(user(-33), 'strict', range, { isolated: false, engaged: true })).toMatchObject({ ok: false, why: 'far', userLike: true });
    expect(judgeUtterance(user(-33), 'strict', range, { isolated: true, engaged: true, busy: true })).toMatchObject({ ok: false, why: 'far' });
    expect(judgeUtterance(user(-37), 'strict', range, { isolated: true, engaged: true })).toMatchObject({ ok: false, why: 'far' });
    // a long soft "take" is a TV / a talk show, not a reply
    expect(judgeUtterance(user(-33, { voicedMs: 5200 }), 'strict', range, { isolated: true, engaged: true })).toMatchObject({ ok: false, why: 'far' });
  });

  it('one loud take learnt, then a normal take while a task runs: still the user (release regression, X11 human)', () => {
    // app log: "far: voice -26.2 dBFS, 8.4 dB under the user's typical -17.8 dBFS (takes -14.6…-14.6, 1),
    // floor -25.8 dBFS (a task runs) (user-like) (agent thinking)"
    const range = new UserVoiceRange(() => 0);
    range.learn(st(690, -14.6, -51, 55, 0.99));
    const take = st(630, -26.2, -67.0, 56.8, 0.98);
    expect(judgeUtterance(take, 'strict', range, { busy: true })).toEqual({ ok: true });
    expect(judgeUtterance(take, 'strict', range, { busy: true, isolated: false })).toEqual({ ok: true });
    // never looser than before any take was learnt: under the assumed level's plain floor (−29)
    // the take is judged as before, and a noise-like sound gets no relief
    const below = st(630, -30.5, -67.0, 56.8, 0.98);
    expect(judgeUtterance(below, 'strict', range, { busy: true }).ok).toBe(judgeUtterance(below, 'strict', null, { busy: true }).ok);
    expect(judgeUtterance(st(630, -26.2, -40, 14, 0.75), 'strict', range, { busy: true })).toMatchObject({ ok: false });
    // three takes learnt: the learnt range rules again
    range.learn(st(690, -14.8, -51, 55, 0.99));
    range.learn(st(690, -15, -51, 55, 0.99));
    expect(judgeUtterance(take, 'strict', range, { busy: true })).toMatchObject({ ok: false, why: 'far' });
  });

  it('short replies ("oui", "stop") pass; noise-like or quiet ones do not', () => {
    const range = new UserVoiceRange(() => 0);
    range.learn(user(-18));
    expect(judgeUtterance(user(-24, { voicedMs: 150 }), 'strict', range)).toEqual({ ok: true });
    expect(judgeUtterance(user(-24, { voicedMs: 90 }), 'strict', range, { command: true })).toEqual({ ok: true });
    expect(judgeUtterance(user(-24, { voicedMs: 60 }), 'strict', range)).toMatchObject({ ok: false, why: 'short' });
    expect(judgeUtterance(user(-24, { voiceProb: 0.5 }), 'strict', range)).toMatchObject({ ok: false, why: 'unsure' });
    expect(judgeUtterance(user(-24, { snrDb: 15 }), 'strict', range)).toMatchObject({ ok: false, why: 'snr' });
    expect(judgeUtterance(user(-55), 'strict', range)).toMatchObject({ ok: false, why: 'quiet' });
    expect(judgeUtterance(undefined, 'max', range)).toEqual({ ok: true });
    expect(judgeUtterance(user(-60), 'off', range)).toEqual({ ok: true });
  });

  it('before any take: the assumed level; the second isolated soft take adapts by itself', () => {
    let t = 0;
    const range = new UserVoiceRange(() => t);
    // not engaged (no conversation yet): a soft isolated take is rejected once…
    // −33.5: under the assumed floor (−21 − 8 − 3 = −32), inside the doubt zone (down to −35)
    expect(judgeUtterance(user(-31), 'strict', range)).toEqual({ ok: true });
    const g1 = judgeUtterance(user(-33.5), 'strict', range, { isolated: true, engaged: false });
    expect(g1).toMatchObject({ ok: false, why: 'far', userLike: true, doubtZone: true });
    range.noteRejected(user(-33.5), g1);
    t = 20_000;
    // …the second one is accepted
    expect(judgeUtterance(user(-34), 'strict', range, { isolated: true, engaged: false })).toMatchObject({ ok: true, doubt: true });
  });

  it('the range is learnt over the takes, never dragged under the loudest − 6 dB, and forgets slowly', () => {
    let t = 0;
    const range = new UserVoiceRange(() => t);
    expect(range.range(-19)).toBeNull();
    range.learn(user(-15));
    expect(range.range(-19)?.typical).toBe(-17); // median of the take and the prior
    for (const db of [-30, -31, -32, -29]) range.learn(user(db));
    const r = range.range(-19)!;
    expect(r.typical).toBe(-21); // the median would be −30: not under the loudest − 6
    expect(r.low).toBe(-32);
    t = 7 * 60_000;
    expect(range.range(-19)!.typical).toBe(-26); // 5 dB after 7 minutes without a turn
  });
});
