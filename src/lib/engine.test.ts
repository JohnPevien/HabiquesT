import { describe, expect, test } from "vitest";

import {
  CORRECTION_WINDOW_DAYS,
  createInitialState,
  type Goal,
  type Habit,
  type Momentum,
  type Occurrence,
  type Task,
  addGoal,
  addTask,
  completeTask,
  computeGoalMomentum,
  computePace,
  effortXp,
  isScheduledOn,
  levelFromXp,
  markOccurrence,
  normalizeTag,
  occurrencesEditable,
  occurrencesForDate,
  reopenTask,
  restOccurrence,
  scheduleForDay,
  targetCountForSchedule,
  weekStartDayKey,
  xpForOccurrenceCompletion,
} from "@/lib/engine";

// Deterministic clock: every scenario pins "now" to a fixed instant.
// 2026-09-24 is a Thursday. Profile timezone is fixed per scenario.
const NOW = "2026-09-24T15:00:00Z"; // 3 PM UTC = 11 PM in Asia/Singapore (+08:00)

const clock = () => new Date(NOW);

const SG = "Asia/Singapore"; // UTC+8, no DST — day ends 4 PM UTC

function habitWith(overrides: Partial<Habit> = {}): Habit {
  return {
    id: "h1",
    title: "Morning run",
    tags: ["fitness"],
    effort: "medium",
    schedule: { kind: "daily" },
    createdAt: "2026-09-01",
    ...overrides,
  };
}

function seededOccurrence(overrides: Partial<Occurrence> = {}): Occurrence {
  return {
    id: "o1",
    habitId: "h1",
    date: "2026-09-24", // local day key
    metCount: null, // null = unresolved (day not closed); number = resolved
    targetCount: 1,
    isRest: false,
    status: "pending",
    xpAwarded: false,
    ...overrides,
  };
}
describe("normalizeTag", () => {
  test("folds case and trims so #Fitness and #fitness are one tag", () => {
    expect(normalizeTag("  Fitness ")).toBe(normalizeTag("fitness"));
    expect(normalizeTag("Fitness")).toBe("fitness");
  });

  test("caps length at 30 characters", () => {
    expect(normalizeTag("a".repeat(40))).toHaveLength(30);
  });

  test("rejects empty and whitespace-only tags", () => {
    expect(normalizeTag("")).toBeNull();
    expect(normalizeTag("   ")).toBeNull();
  });
});

describe("goal momentum — the honest ratio", () => {
  test("met daily habit over the last 7 days scores 100%", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();

    // Seven fully met occurrences in the window, including today.
    const occs: Occurrence[] = [0, 1, 2, 3, 4, 5, 6].map((i) =>
      seededOccurrence({
        id: `o${i}`,
        date: `2026-09-${18 + i}`,
        metCount: 1,
        targetCount: 1,
        status: "met",
      }),
    );

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [] },
    });

    expect(momentum.score).toBe(100);
    expect(momentum.evidence.met).toBe(7);
    expect(momentum.evidence.total).toBe(7);
  });

  test("one missed day in seven yields 6/7, not a broken streak", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();
    const occs: Occurrence[] = [];
    for (let i = 0; i < 7; i++) {
      const met = i === 3 ? 0 : 1; // miss on 2026-09-21
      occs.push(
        seededOccurrence({
          id: `o${i}`,
          date: `2026-09-${18 + i}`,
          metCount: met,
          targetCount: 1,
          status: met === 1 ? "met" : "missed",
        }),
      );
    }

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [] },
    });

    expect(momentum.score).toBe(86); // 6/7 = 85.7 → 86
    expect(momentum.evidence.met).toBe(6);
    expect(momentum.evidence.total).toBe(7);
  });

  test("times-per-day quota scores proportionally: 2 of 3 done is 2/3 credit", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Hydrate",
      watchedTags: ["health"],
    }).goal;
    const habit = habitWith({
      tags: ["health"],
      schedule: { kind: "times-per-day", count: 3 },
    });
    const occs: Occurrence[] = [];
    for (let i = 0; i < 7; i++) {
      const metCount = i === 6 ? 2 : 3; // today partially done
      occs.push(
        seededOccurrence({
          id: `o${i}`,
          date: `2026-09-${18 + i}`,
          metCount,
          targetCount: 3,
          status: metCount === 3 ? "met" : "partial",
        }),
      );
    }

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [] },
    });

    // 6 days × 3 + 2 = 20 of 21 planned.
    expect(momentum.score).toBe(95); // 20/21 = 95.2 → 95
    expect(momentum.evidence.met).toBe(20);
    expect(momentum.evidence.total).toBe(21);
  });

  test("a completed tagged task counts as one met period", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();
    const occs: Occurrence[] = [];
    for (let i = 0; i < 6; i++) {
      occs.push(
        seededOccurrence({
          id: `o${i}`,
          date: `2026-09-${18 + i}`,
          metCount: 1,
          targetCount: 1,
          status: "met",
        }),
      );
    }
    const task: Task = {
      id: "t1",
      title: "Book race entry",
      tags: ["fitness"],
      effort: "medium",
      dueDate: null,
      completedAt: "2026-09-24T02:00:00Z",
      xpAwarded: false,
      createdAt: "2026-09-20",
    };

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [task] },
    });

    // 6 habit days + 1 task = 7 of 7 — a task lifts the score exactly one period.
    expect(momentum.score).toBe(100);
    expect(momentum.evidence.met).toBe(7);
    expect(momentum.evidence.total).toBe(7);
  });

  test("empty window shows 'No score yet', never 0% or 100%", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Learn chess",
      watchedTags: ["chess"],
    }).goal;
    const habit = habitWith({ tags: ["chess"], createdAt: "2026-09-24" });

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: [], tasks: [] },
    });

    expect(momentum.score).toBeNull();
    expect(momentum.evidence.met).toBe(0);
    expect(momentum.evidence.total).toBe(0);
  });

  test("zero-percent score carries a restart affordance, never a bare zero", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();
    const occs: Occurrence[] = [];
    for (let i = 0; i < 7; i++) {
      occs.push(
        seededOccurrence({
          id: `o${i}`,
          date: `2026-09-${18 + i}`,
          metCount: 0,
          targetCount: 1,
          status: "missed",
        }),
      );
    }

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [] },
    });

    expect(momentum.score).toBe(0);
    expect(momentum.restartRecommended).toBe(true);
  });

  test("only occurrences inside the rolling 7-day local window count", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();
    const occs: Occurrence[] = [
      // Old miss (2026-09-10) must age out of the score entirely.
      seededOccurrence({
        id: "old",
        date: "2026-09-10",
        metCount: 0,
        targetCount: 1,
        status: "missed",
      }),
      // Window: 2026-09-18..24 local (SG). All met.
      ...[0, 1, 2, 3, 4, 5, 6].map((i) =>
        seededOccurrence({
          id: `o${i}`,
          date: `2026-09-${18 + i}`,
          metCount: 1,
          targetCount: 1,
          status: "met",
        }),
      ),
    ];

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [] },
    });

    expect(momentum.score).toBe(100); // the ancient miss did not dent it
    expect(momentum.evidence.total).toBe(7);
  });

  test("rest days drop out of the denominator — neither help nor hurt", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();
    const occs: Occurrence[] = [];
    for (let i = 0; i < 7; i++) {
      const isRest = i === 2;
      occs.push(
        seededOccurrence({
          id: `o${i}`,
          date: `2026-09-${18 + i}`,
          metCount: isRest ? null : 1,
          targetCount: isRest ? 0 : 1,
          isRest,
          status: isRest ? "rest" : "met",
        }),
      );
    }

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [] },
    });

    expect(momentum.score).toBe(100); // 6 of 6, not 6 of 7
    expect(momentum.evidence.total).toBe(6);
  });

  test("a goal only scores actions whose tags it watches", () => {
    const state = createInitialState();
    const fitness = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const work = addGoal(state, {
      title: "Ship product",
      watchedTags: ["work"],
    }).goal;
    // Created today so only today's seeded occurrence is in scope.
    const habit = habitWith({
      tags: ["fitness", "work"],
      createdAt: "2026-09-24",
    });
    const occs: Occurrence[] = [
      seededOccurrence({
        id: "o1",
        date: "2026-09-24",
        metCount: 1,
        targetCount: 1,
        status: "met",
      }),
    ];

    const engineState = {
      ...state,
      habits: [habit],
      occurrences: occs,
      tasks: [],
    };
    const fitnessMomentum = computeGoalMomentum(fitness.id, {
      now: clock(),
      timezone: SG,
      state: engineState,
    });
    const workMomentum = computeGoalMomentum(work.id, {
      now: clock(),
      timezone: SG,
      state: engineState,
    });

    expect(fitnessMomentum.score).toBe(100);
    expect(workMomentum.score).toBe(100); // both goals watch a matching tag
  });
});

describe("day closure and the correction window", () => {
  test("a day is not closed until local midnight passes", () => {
    // 15:00 UTC = 23:00 in SG — Thursday is still open.
    const occs = [seededOccurrence({ date: "2026-09-24" })];
    expect(occurrencesForDate(occs, "2026-09-24")).toHaveLength(1);

    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    // Created today so no closed scheduled day precedes the open one:
    // this isolates "open days never count" from missed-day synthesis.
    const habit = habitWith({ createdAt: "2026-09-24" });
    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: { ...state, habits: [habit], occurrences: occs, tasks: [] },
    });

    // Today is pending, not missed: an open day must never count against the player.
    expect(momentum.score).toBeNull();
  });

  test("today plus the previous two closed local days are editable; older locks", () => {
    const occs = ["2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24"].map(
      (date, i) =>
        seededOccurrence({
          id: `o${i}`,
          date,
          metCount: null,
          status: "pending",
        }),
    );

    // In SG at 23:00 Thursday 2026-09-24: editable = today (24) + 2 closed days (23, 22).
    // Monday 2026-09-21 is outside the correction window and therefore locked.
    expect(occurrencesEditable(occs, { now: clock(), timezone: SG })).toEqual([
      "2026-09-22",
      "2026-09-23",
      "2026-09-24",
    ]);
  });

  test("marking a rest day inside the correction window removes it from scoring", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    // Created on the first seeded day so days before the seed are not
    // synthesized as missed closed periods.
    const habit = habitWith({ createdAt: "2026-09-22" });
    const occs = [0, 1, 2].map((i) =>
      seededOccurrence({
        id: `o${i}`,
        date: `2026-09-${22 + i}`,
        metCount: 1,
        targetCount: 1,
        status: "met",
      }),
    );
    const rested = restOccurrence(occs[0], { now: clock(), timezone: SG });
    expect(rested.isRest).toBe(true);
    expect(rested.metCount).toBeNull();
    expect(rested.status).toBe("rest");

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: {
        ...state,
        habits: [habit],
        occurrences: [rested, occs[1], occs[2]],
        tasks: [],
      },
    });
    expect(momentum.evidence.total).toBe(2); // the rested day left the denominator
  });

  test("marking a pending occurrence met inside the correction window restores its credit", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();
    const occs = [0, 1, 2, 3, 4, 5, 6].map((i) =>
      seededOccurrence({
        id: `o${i}`,
        date: `2026-09-${18 + i}`,
        metCount: i === 5 ? 0 : 1, // Wednesday missed...
        targetCount: 1,
        status: i === 5 ? "missed" : "met",
      }),
    );

    const corrected = markOccurrence(occs[5], {
      metCount: 1,
      now: clock(),
      timezone: SG,
    });
    expect(corrected.status).toBe("met");

    const momentum = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: {
        ...state,
        habits: [habit],
        occurrences: occs.map((o, i) => (i === 5 ? corrected : o)),
        tasks: [],
      },
    });
    expect(momentum.score).toBe(100);
  });
});

describe("XP — permanent, once per actual completion", () => {
  test("effort maps to 5/10/20 XP", () => {
    expect(effortXp("small")).toBe(5);
    expect(effortXp("medium")).toBe(10);
    expect(effortXp("major")).toBe(20);
  });

  test("an occurrence pays XP exactly once, even after reopen-recomplete cycles", () => {
    const habit = habitWith({ effort: "major" });

    // First completion pays.
    const first = xpForOccurrenceCompletion(
      seededOccurrence({
        metCount: 1,
        targetCount: 1,
        status: "met",
        xpAwarded: false,
      }),
      habit,
    );
    expect(first).toBe(20);

    // Second call on an already-paid occurrence pays nothing.
    const second = xpForOccurrenceCompletion(
      seededOccurrence({
        metCount: 1,
        targetCount: 1,
        status: "met",
        xpAwarded: true,
      }),
      habit,
    );
    expect(second).toBe(0);
  });
});

describe("level curve", () => {
  test("level 1 at zero XP; gentle increasing curve; no cap", () => {
    expect(levelFromXp(0).level).toBe(1);
    expect(levelFromXp(10).level).toBe(2);
    expect(levelFromXp(10_000).level).toBeGreaterThan(20);
    // monotone: more XP never lowers the level
    let last = 1;
    for (let xp = 0; xp <= 5000; xp += 50) {
      const lv = levelFromXp(xp).level;
      expect(lv).toBeGreaterThanOrEqual(last);
      last = lv;
    }
  });
});

describe("pace — only when metric AND target date exist", () => {
  const base = { title: "Read more", watchedTags: ["reading"] };

  test("no metric or no date means no pace status", () => {
    const state = createInitialState();
    const goal = addGoal(state, base).goal;
    expect(computePace(goal, { now: clock(), timezone: SG })).toBeNull();
  });

  test("metric progress at or above elapsed time fraction is On Pace or Ahead", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      ...base,
      createdAt: "2026-09-09",
      metric: { target: 12, current: 7, unit: "books" },
      targetDate: "2026-10-09",
    }).goal;
    const pace = computePace(goal, { now: clock(), timezone: SG });
    expect(["on-pace", "ahead"]).toContain(pace?.status);
  });

  test("metric progress well below elapsed time fraction is Behind", () => {
    const state = createInitialState();
    // Half the time gone, only 1 of 12 done → behind.
    const goal = addGoal(state, {
      ...base,
      createdAt: "2026-09-09",
      metric: { target: 12, current: 1, unit: "books" },
      targetDate: "2026-10-09",
    }).goal;
    expect(computePace(goal, { now: clock(), timezone: SG })?.status).toBe(
      "behind",
    );
  });
});

describe("tasks", () => {
  test("completing then reopening a task does not double-count in momentum", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Get fit",
      watchedTags: ["fitness"],
    }).goal;
    const habit = habitWith();
    const occs = [0, 1, 2, 3, 4, 5].map((i) =>
      seededOccurrence({
        id: `o${i}`,
        date: `2026-09-${18 + i}`,
        metCount: 1,
        targetCount: 1,
        status: "met",
      }),
    );
    const { task } = addTask(state, {
      title: "Buy shoes",
      tags: ["fitness"],
      effort: "small",
      dueDate: null,
    });

    const completed = completeTask(task, { now: clock() });
    const withTask = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: {
        ...state,
        habits: [habit],
        occurrences: occs,
        tasks: [completed],
      },
    });
    expect(withTask.evidence.total).toBe(7); // 6 habit days + 1 completed task

    const reopened = reopenTask(completed, { now: clock() });
    const withoutTask = computeGoalMomentum(goal.id, {
      now: clock(),
      timezone: SG,
      state: {
        ...state,
        habits: [habit],
        occurrences: occs,
        tasks: [reopened],
      },
    });
    expect(withoutTask.evidence.total).toBe(6); // reopen removed the credit — no ghost period
  });
});

describe("CORRECTION_WINDOW_DAYS contract", () => {
  test("window is today plus the previous two closed days", () => {
    expect(CORRECTION_WINDOW_DAYS).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Schedules — scheduleForDay / isScheduledOn (backlog #3 #8)
// 2026-09-20 is a Sunday, 21 Monday, 22 Tuesday, 23 Wednesday,
// 24 Thursday (today), 25 Friday, 18 Friday, 19 Saturday.
// ---------------------------------------------------------------------------

describe("scheduleForDay and isScheduledOn", () => {
  test("daily habit is scheduled every active day, never before creation", () => {
    const habit = habitWith(); // created 2026-09-01, daily
    expect(isScheduledOn(habit, "2026-08-31")).toBe(false);
    expect(isScheduledOn(habit, "2026-09-01")).toBe(true);
    expect(isScheduledOn(habit, "2026-09-24")).toBe(true);
    expect(scheduleForDay(habit, "2026-09-24")).toEqual({ kind: "daily" });
  });

  test("weekdays habit is scheduled only on its chosen weekdays", () => {
    const habit = habitWith({
      schedule: { kind: "weekdays", days: [1, 3, 5] },
    });
    expect(isScheduledOn(habit, "2026-09-19")).toBe(false); // Saturday
    expect(isScheduledOn(habit, "2026-09-21")).toBe(true); // Monday
    expect(isScheduledOn(habit, "2026-09-22")).toBe(false); // Tuesday
    expect(isScheduledOn(habit, "2026-09-23")).toBe(true); // Wednesday
    expect(isScheduledOn(habit, "2026-09-24")).toBe(false); // Thursday
  });

  test("an empty weekdays schedule is never scheduled (unscheduled habit)", () => {
    const habit = habitWith({ schedule: { kind: "weekdays", days: [] } });
    expect(isScheduledOn(habit, "2026-09-21")).toBe(false);
    expect(isScheduledOn(habit, "2026-09-24")).toBe(false);
  });

  test("times-per-day and times-per-week habits are schedulable on every active day", () => {
    const perDay = habitWith({
      schedule: { kind: "times-per-day", count: 3 },
    });
    const perWeek = habitWith({
      schedule: { kind: "times-per-week", count: 2 },
    });
    for (const day of ["2026-09-20", "2026-09-21", "2026-09-24"]) {
      expect(isScheduledOn(perDay, day)).toBe(true);
      expect(isScheduledOn(perWeek, day)).toBe(true);
    }
    expect(isScheduledOn(perWeek, "2026-08-31")).toBe(false);
  });

  test("archivedAt is the first excluded day: the day before still counts, from archivedAt on never", () => {
    const habit = habitWith({ archivedAt: "2026-09-23" });
    expect(isScheduledOn(habit, "2026-09-22")).toBe(true);
    expect(isScheduledOn(habit, "2026-09-23")).toBe(false);
    expect(isScheduledOn(habit, "2026-09-24")).toBe(false);

    const weekly = habitWith({
      archivedAt: "2026-09-23",
      schedule: { kind: "times-per-week", count: 2 },
    });
    expect(isScheduledOn(weekly, "2026-09-22")).toBe(true);
    expect(isScheduledOn(weekly, "2026-09-23")).toBe(false);
  });

  test("scheduleHistory resolves the schedule in effect on each day; habit.schedule is the latest", () => {
    const habit = habitWith({
      schedule: { kind: "weekdays", days: [1] },
      scheduleHistory: [
        { from: "2026-09-01", schedule: { kind: "daily" } },
        { from: "2026-09-23", schedule: { kind: "weekdays", days: [1] } },
      ],
    });
    expect(scheduleForDay(habit, "2026-09-22")).toEqual({ kind: "daily" });
    expect(scheduleForDay(habit, "2026-09-23")).toEqual({
      kind: "weekdays",
      days: [1],
    });
    // Friday under the new Monday-only schedule; note 2026-09-25 is a Friday.
    expect(scheduleForDay(habit, "2026-09-25")).toEqual({
      kind: "weekdays",
      days: [1],
    });
    // The old daily era still schedules the Tuesday; the new era does not
    // schedule Thursday 2026-09-24.
    expect(isScheduledOn(habit, "2026-09-22")).toBe(true);
    expect(isScheduledOn(habit, "2026-09-24")).toBe(false);
  });

  test("days before the first history entry use the earliest recorded schedule", () => {
    const habit = habitWith({
      schedule: { kind: "weekdays", days: [1] },
      scheduleHistory: [
        { from: "2026-09-10", schedule: { kind: "daily" } },
        { from: "2026-09-23", schedule: { kind: "weekdays", days: [1] } },
      ],
    });
    expect(scheduleForDay(habit, "2026-09-05")).toEqual({ kind: "daily" });
  });

  test("targetCountForSchedule maps each schedule kind to its per-period target", () => {
    expect(targetCountForSchedule({ kind: "daily" })).toBe(1);
    expect(targetCountForSchedule({ kind: "weekdays", days: [1] })).toBe(1);
    expect(targetCountForSchedule({ kind: "times-per-day", count: 3 })).toBe(3);
    expect(targetCountForSchedule({ kind: "times-per-week", count: 2 })).toBe(
      2,
    );
  });

  test("weekStartDayKey is re-exported from the engine for server aggregation", () => {
    expect(weekStartDayKey("2026-09-24", 1)).toBe("2026-09-21");
    expect(weekStartDayKey("2026-09-24", 0)).toBe("2026-09-20");
  });
});

// ---------------------------------------------------------------------------
// Momentum from real schedules — missed closed periods, archive, achieved
// Window for NOW in SG is 2026-09-18..24; today (24) is still open.
// ---------------------------------------------------------------------------

function scoreWith(input: {
  habit: Habit;
  occurrences?: Occurrence[];
  tasks?: Task[];
  goal?: Partial<Goal>;
  weekStart?: 0 | 1;
}): Momentum {
  const goal: Goal = {
    id: "g1",
    title: "Goal",
    watchedTags: [...input.habit.tags],
    createdAt: "2026-09-01",
    ...input.goal,
  };
  return computeGoalMomentum(goal.id, {
    now: clock(),
    timezone: SG,
    ...(input.weekStart !== undefined ? { weekStart: input.weekStart } : {}),
    state: {
      goals: [goal],
      habits: [input.habit],
      occurrences: input.occurrences ?? [],
      tasks: input.tasks ?? [],
      campaigns: [],
      xp: 0,
    },
  });
}

function occOn(
  date: string,
  metCount: number | null,
  overrides: Partial<Occurrence> = {},
): Occurrence {
  return seededOccurrence({
    id: `o-${date}`,
    date,
    metCount,
    status:
      metCount === null
        ? "pending"
        : metCount === 0
          ? "missed"
          : metCount >= 1
            ? "met"
            : "partial",
    ...overrides,
  });
}

describe("missed closed periods are synthesized from the schedule", () => {
  test("a daily habit with no stored rows still misses its six closed days; open today is excluded", () => {
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-18" }),
    });
    expect(momentum.evidence).toEqual({ met: 0, total: 6 });
    expect(momentum.score).toBe(0);
    expect(momentum.restartRecommended).toBe(true);
  });

  test("synthesis starts at habit creation: days before creation are not planned", () => {
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-22" }),
      occurrences: [occOn("2026-09-22", 1)],
    });
    // Closed planned days: 22 (met) and 23 (synthesized miss). Today open.
    expect(momentum.evidence).toEqual({ met: 1, total: 2 });
    expect(momentum.score).toBe(50);
  });

  test("weekday schedules synthesize misses only on scheduled closed days", () => {
    const momentum = scoreWith({
      habit: habitWith({
        createdAt: "2026-09-18",
        schedule: { kind: "weekdays", days: [1, 3, 5] },
      }),
      occurrences: [occOn("2026-09-21", 1)],
    });
    // Scheduled closed days in window: Fri 18, Mon 21 (met), Wed 23.
    expect(momentum.evidence).toEqual({ met: 1, total: 3 });
    expect(momentum.score).toBe(33);
  });

  test("stored rows on unscheduled days earn no credit and enter no denominator", () => {
    const momentum = scoreWith({
      habit: habitWith({
        createdAt: "2026-09-18",
        schedule: { kind: "weekdays", days: [1, 3, 5] },
      }),
      occurrences: [
        occOn("2026-09-18", 1),
        occOn("2026-09-19", 1), // Saturday: unscheduled, ignored
        occOn("2026-09-21", 1),
        occOn("2026-09-22", 1), // Tuesday: unscheduled, ignored
        occOn("2026-09-23", 0),
      ],
    });
    expect(momentum.evidence).toEqual({ met: 2, total: 3 });
    expect(momentum.score).toBe(67);
  });

  test("times-per-day: a closed day with no row misses its full quota; today's partial row counts live", () => {
    const momentum = scoreWith({
      habit: habitWith({
        tags: ["health"],
        schedule: { kind: "times-per-day", count: 3 },
        createdAt: "2026-09-22",
      }),
      occurrences: [
        occOn("2026-09-22", 1, { targetCount: 3, status: "partial" }),
        occOn("2026-09-24", 2, { targetCount: 3, status: "partial" }),
      ],
    });
    // 22: 1/3 stored · 23: synthesized 0/3 · today 24: 2/3 live.
    expect(momentum.evidence).toEqual({ met: 3, total: 9 });
    expect(momentum.score).toBe(33);
  });

  test("a pending row on a closed day is a miss; a pending row today is not penalized", () => {
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-22" }),
      occurrences: [
        occOn("2026-09-22", null),
        occOn("2026-09-23", 1),
        occOn("2026-09-24", null),
      ],
    });
    expect(momentum.evidence).toEqual({ met: 1, total: 2 });
    expect(momentum.score).toBe(50);
  });

  test("open today with no row never enters the denominator", () => {
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-22" }),
      occurrences: [occOn("2026-09-22", 1), occOn("2026-09-23", 1)],
    });
    expect(momentum.evidence).toEqual({ met: 2, total: 2 });
    expect(momentum.score).toBe(100);
  });
});

describe("archived habits keep pre-archive credit and demand nothing after", () => {
  test("daily: misses and credit before archivedAt count; archivedAt onward demands nothing", () => {
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-18", archivedAt: "2026-09-23" }),
      occurrences: [
        occOn("2026-09-18", 1),
        occOn("2026-09-19", 0),
        occOn("2026-09-20", 1),
        occOn("2026-09-21", 1),
        occOn("2026-09-22", 1),
      ],
    });
    // 23 (archivedAt, first excluded) and today 24 demand nothing.
    expect(momentum.evidence).toEqual({ met: 4, total: 5 });
    expect(momentum.score).toBe(80);
  });

  test("no synthesis after archive even with no stored rows", () => {
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-22", archivedAt: "2026-09-24" }),
      occurrences: [occOn("2026-09-22", 1)],
    });
    // Only 22 planned (met) and 23 synthesized miss; today 24 is archived+open.
    expect(momentum.evidence).toEqual({ met: 1, total: 2 });
  });
});

describe("schedule history in momentum: past keeps its schedule, future uses the new one", () => {
  test("a mid-window change stops demanding the old schedule and starts the new one", () => {
    const momentum = scoreWith({
      habit: habitWith({
        createdAt: "2026-09-18",
        schedule: { kind: "weekdays", days: [1] },
        scheduleHistory: [
          { from: "2026-09-18", schedule: { kind: "daily" } },
          { from: "2026-09-23", schedule: { kind: "weekdays", days: [1] } },
        ],
      }),
      // Daily era through Tue 22 (22 has no row -> synthesized miss);
      // Wed 23 is Monday-only era (unscheduled) and today Thu 24 likewise.
      occurrences: [
        occOn("2026-09-18", 1),
        occOn("2026-09-19", 1),
        occOn("2026-09-20", 1),
        occOn("2026-09-21", 1),
      ],
    });
    expect(momentum.evidence).toEqual({ met: 4, total: 5 });
    expect(momentum.score).toBe(80);
  });
});

describe("achieved goals stop accruing expectations after the achieved day", () => {
  test("habit periods after the achieved day do not count, stored or synthesized", () => {
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-18" }),
      occurrences: [
        occOn("2026-09-18", 1),
        occOn("2026-09-19", 1),
        occOn("2026-09-20", 1),
        occOn("2026-09-21", 1),
        occOn("2026-09-22", 1),
        occOn("2026-09-23", 0), // after achievement: ignored
      ],
      goal: { achievedAt: "2026-09-22T12:00:00Z" }, // 20:00 SG on Sep 22
    });
    expect(momentum.evidence).toEqual({ met: 5, total: 5 });
    expect(momentum.score).toBe(100);
  });

  test("tasks completed after the achieved day do not count either", () => {
    const task: Task = {
      id: "t-after",
      title: "Late task",
      tags: ["fitness"],
      effort: "small",
      dueDate: null,
      completedAt: "2026-09-23T02:00:00Z",
      xpAwarded: false,
      createdAt: "2026-09-18",
    };
    const momentum = scoreWith({
      habit: habitWith({ createdAt: "2026-09-18" }),
      occurrences: [
        occOn("2026-09-18", 1),
        occOn("2026-09-19", 1),
        occOn("2026-09-20", 1),
        occOn("2026-09-21", 1),
        occOn("2026-09-22", 1),
        occOn("2026-09-23", 1),
      ],
      tasks: [task],
      goal: { achievedAt: "2026-09-22" },
    });
    // Habit through the achieved day only (5), late task excluded.
    expect(momentum.evidence).toEqual({ met: 5, total: 5 });
    expect(momentum.score).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// Weekly aggregation from daily entries (backlog #3).
// Monday weeks: prev week Mon 14–Sun 20 (closed, end inside window),
// current week Mon 21–Sun 27 (open on Thu 24, must not penalize).
// ---------------------------------------------------------------------------

describe("times-per-week aggregates daily entries by profile week", () => {
  const weekly = (overrides: Partial<Habit> = {}): Habit =>
    habitWith({
      schedule: { kind: "times-per-week", count: 3 },
      createdAt: "2026-09-14",
      ...overrides,
    });

  test("the closed week scores its aggregated daily count; the open week neither helps nor hurts", () => {
    const momentum = scoreWith({
      habit: weekly(),
      occurrences: [
        occOn("2026-09-14", 1),
        occOn("2026-09-16", 1),
        occOn("2026-09-18", 1),
        // Open current week: completions logged, period not yet scored.
        occOn("2026-09-21", 1),
        occOn("2026-09-22", 1),
      ],
      weekStart: 1,
    });
    expect(momentum.evidence).toEqual({ met: 3, total: 3 });
    expect(momentum.score).toBe(100);
  });

  test("a closed week with no daily entries is a synthesized miss of the full count", () => {
    const momentum = scoreWith({ habit: weekly(), weekStart: 1 });
    expect(momentum.evidence).toEqual({ met: 0, total: 3 });
    expect(momentum.score).toBe(0);
  });

  test("daily metCounts sum within the week and cap at the weekly count", () => {
    const momentum = scoreWith({
      habit: weekly(),
      occurrences: [occOn("2026-09-14", 2), occOn("2026-09-16", 2)],
      weekStart: 1,
    });
    expect(momentum.evidence).toEqual({ met: 3, total: 3 });
    expect(momentum.score).toBe(100);
  });

  test("week boundary follows weekStart: a Sunday completion falls in different weeks under Sun vs Mon start", () => {
    const habit = weekly({ createdAt: "2026-09-13" });
    const occurrences = [
      occOn("2026-09-18", 1),
      occOn("2026-09-19", 1),
      occOn("2026-09-20", 1), // Sunday
    ];
    // Monday-start: Sun 20 belongs to the closed week 14–20 -> 3/3.
    const monday = scoreWith({ habit, occurrences, weekStart: 1 });
    expect(monday.evidence).toEqual({ met: 3, total: 3 });
    expect(monday.score).toBe(100);
    // Sunday-start: Sun 20 starts the still-open week 20–26 (excluded);
    // the closed week 13–19 holds only Fri 18 + Sat 19 -> 2/3.
    const sunday = scoreWith({ habit, occurrences, weekStart: 0 });
    expect(sunday.evidence).toEqual({ met: 2, total: 3 });
    expect(sunday.score).toBe(67);
  });

  test("weekStart defaults to Monday when the context omits it", () => {
    const momentum = scoreWith({
      habit: weekly({ createdAt: "2026-09-13" }),
      occurrences: [
        occOn("2026-09-18", 1),
        occOn("2026-09-19", 1),
        occOn("2026-09-20", 1),
      ],
    });
    expect(momentum.evidence).toEqual({ met: 3, total: 3 });
  });

  test("archiving mid-week preserves pre-archive daily credit in that week and ignores later entries", () => {
    const momentum = scoreWith({
      habit: weekly({ archivedAt: "2026-09-20" }), // active through Sat 19
      occurrences: [
        occOn("2026-09-14", 1),
        occOn("2026-09-16", 1),
        occOn("2026-09-19", 1),
        occOn("2026-09-20", 1), // first excluded day: ignored
      ],
      weekStart: 1,
    });
    expect(momentum.evidence).toEqual({ met: 3, total: 3 });
    expect(momentum.score).toBe(100);
  });

  test("a weekly habit created today has no closed week yet: no score", () => {
    const momentum = scoreWith({
      habit: weekly({ createdAt: "2026-09-24" }),
      weekStart: 1,
    });
    expect(momentum.score).toBeNull();
    expect(momentum.evidence).toEqual({ met: 0, total: 0 });
  });

  test("legacy week-key rows score as their profile week and are not double-counted with daily rows", () => {
    const momentum = scoreWith({
      habit: weekly({ schedule: { kind: "times-per-week", count: 2 } }),
      occurrences: [
        // 2026-W38 is Mon Sep 14 – Sun Sep 20 (ISO week).
        seededOccurrence({
          id: "legacy-week",
          date: "2026-W38",
          metCount: 2,
          targetCount: 2,
          status: "met",
        }),
        occOn("2026-09-15", 1), // daily row in same week: must not double-count
      ],
      weekStart: 1,
    });
    expect(momentum.evidence).toEqual({ met: 2, total: 2 });
    expect(momentum.score).toBe(100);
  });
});

describe("pace across DST and calendar boundaries", () => {
  test("date-only createdAt is read as a local calendar day in a western zone, across spring-forward", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Run more",
      watchedTags: ["running"],
      createdAt: "2026-03-01",
      metric: { target: 10, current: 5, unit: "runs" },
      targetDate: "2026-03-31",
    }).goal;
    // Noon EDT on Mon Mar 16 (day after spring-forward weekend):
    // Mar 1 -> Mar 16 is 15 of 30 days elapsed.
    const pace = computePace(goal, {
      now: new Date("2026-03-16T16:00:00Z"),
      timezone: "America/New_York",
    });
    expect(pace?.expectedFraction).toBeCloseTo(0.5);
    expect(pace?.status).toBe("on-pace");
  });

  test("a zero metric target yields no pace status", () => {
    const state = createInitialState();
    const goal = addGoal(state, {
      title: "Run more",
      watchedTags: ["running"],
      createdAt: "2026-09-01",
      metric: { target: 0, current: 0, unit: "runs" },
      targetDate: "2026-10-01",
    }).goal;
    expect(computePace(goal, { now: clock(), timezone: SG })).toBeNull();
  });
});
