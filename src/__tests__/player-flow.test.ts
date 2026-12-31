// @vitest-environment node
// Backlog #2 signed-in end-to-end, against a real (ephemeral) database:
// PGlite (in-memory Postgres WASM) migrated from drizzle/, driven through
// the REAL guard, server actions, account actions, and loadPlayerView.
// Only the session source, the db client binding, `server-only`, and
// `next/cache` are substituted — no network, no Neon, no real emails.
// Deletion tests run ONLY against this throwaway fixture.

import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import * as schema from "@/db/schema";
import {
  computeGoalMomentum,
  computePace,
  isScheduledOn,
  scheduleForDay,
} from "@/lib/engine";

// Mutable wiring shared with the mock factories below (hoisted by Vitest).
const holder = vi.hoisted(() => ({
  db: null as PgliteDatabase<typeof import("@/db/schema")> | null,
  sessionUserId: null as string | null,
}));

vi.mock("server-only", () => ({}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// The isolated PGlite database, bound before any module under test loads.
vi.mock("@/db/client", () => ({ db: holder.db }));

// Verified Neon session, reduced to the one fact the guard consumes.
vi.mock("@/lib/auth/server", () => ({
  auth: {
    getSession: async () => ({
      data: holder.sessionUserId
        ? { user: { id: holder.sessionUserId } }
        : null,
    }),
  },
}));

// ---------------------------------------------------------------------------
// Types derived from the modules under test, so `tsc` tracks their contracts.
// ---------------------------------------------------------------------------

type ActionsModule = typeof import("@/app/actions");
type AccountActionsModule = typeof import("@/app/account-actions");
type LoadPlayerModule = typeof import("@/lib/load-player");
type PlayerView = Awaited<ReturnType<LoadPlayerModule["loadPlayerView"]>>;

// ---------------------------------------------------------------------------
// Fixture: one PGlite instance per file, migrated from drizzle/; rows are
// truncated (profile cascade) between tests. Clock is pinned so local-day
// math is deterministic: Thu 2026-09-24 15:00 UTC, profile zone UTC.
// ---------------------------------------------------------------------------

const NOW = "2026-09-24T15:00:00.000Z";
const TODAY = "2026-09-24";
const YESTERDAY = "2026-09-23";
const TOO_OLD = "2026-09-21"; // outside today + previous two closed days

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let actions: ActionsModule;
let accountActions: AccountActionsModule;
let loadPlayerView: LoadPlayerModule["loadPlayerView"];

function setSystemTime(iso: string) {
  vi.setSystemTime(new Date(iso));
}

function signInAs(userId: string | null) {
  holder.sessionUserId = userId;
}

function newPlayerId(): string {
  return crypto.randomUUID();
}

async function view(): Promise<PlayerView> {
  return loadPlayerView();
}

function momentumOf(viewData: PlayerView, goalId: string) {
  return computeGoalMomentum(goalId, {
    now: new Date(),
    timezone: viewData.timezone,
    weekStart: viewData.weekStart,
    state: viewData.state,
  });
}

beforeAll(async () => {
  client = new PGlite({ extensions: { pgcrypto } });
  await client.waitReady;
  db = drizzle(client, { schema });
  holder.db = db;
  await migrate(db, { migrationsFolder: join(process.cwd(), "drizzle") });

  // RLS baseline under a synthetic auth.uid() (session GUC). The fixture
  // connection is the superuser, which bypasses RLS, so app queries below
  // are unaffected; the dedicated RLS test drops to non-owner roles.
  await client.exec(`
    create schema if not exists auth;
    create or replace function auth.uid() returns text
      language sql stable as
      $$ select current_setting('test.auth_uid', true) $$;
  `);
  await client.exec(
    readFileSync(join(process.cwd(), "src/db/rls-baseline.sql"), "utf8"),
  );

  // Dynamic imports: the db/client mock must capture the fixture above.
  actions = await import("@/app/actions");
  accountActions = await import("@/app/account-actions");
  loadPlayerView = (await import("@/lib/load-player")).loadPlayerView;
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  signInAs(null);
  vi.useFakeTimers({ toFake: ["Date"] });
  setSystemTime(NOW);
  // Cascade from profiles wipes every player's rows (ephemeral fixture only).
  await db.delete(schema.profiles);
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Guard + lazy profile
// ---------------------------------------------------------------------------

describe("guard and profile", () => {
  test("signed-out actions reject and the view is empty with playerId null", async () => {
    signInAs(null);
    await expect(
      actions.createHabit({
        title: "Run",
        tags: ["fitness"],
        effort: "small",
        schedule: { kind: "daily" },
      }),
    ).rejects.toThrow(/sign-in/i);

    const anon = await view();
    expect(anon.signedIn).toBe(false);
    expect(anon.playerId).toBeNull();
    expect(anon.state.goals).toEqual([]);
    expect(anon.state.habits).toEqual([]);
    expect(anon.xp).toBe(0);
  });

  test("first signed-in load lazily creates exactly one profile row", async () => {
    const playerId = newPlayerId();
    signInAs(playerId);

    const first = await view();
    expect(first.signedIn).toBe(true);
    expect(first.playerId).toBe(playerId);

    await view();
    const rows = await db
      .select()
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, playerId));
    expect(rows).toHaveLength(1);
    expect(rows[0].timezone).toBe("UTC");
  });
});

// ---------------------------------------------------------------------------
// RLS baseline: six owner policies enabled; non-owner role isolation
// ---------------------------------------------------------------------------

describe("RLS baseline", () => {
  test("owner policies exist on all six tables and another role cannot see the owner's profile", async () => {
    const owner = newPlayerId();
    const other = newPlayerId();
    await client.query(
      "insert into app_public.profiles (user_id) values ($1), ($2)",
      [owner, other],
    );

    const policies = await client.query<{ policyname: string }>(
      "select policyname from pg_policies where schemaname = 'app_public' order by policyname",
    );
    expect(policies.rows.map((r) => r.policyname)).toEqual([
      "campaigns_owner_all",
      "goals_owner_all",
      "habits_owner_all",
      "occurrences_owner_all",
      "profiles_owner_all",
      "tasks_owner_all",
    ]);

    const rls = await client.query<{
      relname: string;
      relrowsecurity: boolean;
    }>(
      "select relname, relrowsecurity from pg_class where relnamespace = 'app_public'::regnamespace and relkind = 'r' order by relname",
    );
    expect(rls.rows).toHaveLength(6);
    expect(rls.rows.every((r) => r.relrowsecurity)).toBe(true);

    await client.exec(`
      drop role if exists rls_other;
      create role rls_other login;
      grant usage on schema app_public, auth to rls_other;
      grant select on app_public.profiles to rls_other;
      grant execute on function auth.uid() to rls_other;
    `);
    try {
      await client.query("select set_config('test.auth_uid', $1, false)", [
        other,
      ]);
      await client.query("set role rls_other");
      const mine = await client.query<{ user_id: string }>(
        "select user_id from app_public.profiles",
      );
      expect(mine.rows.map((r) => r.user_id)).toEqual([other]);
      const theirs = await client.query(
        "select user_id from app_public.profiles where user_id = $1",
        [owner],
      );
      expect(theirs.rows).toHaveLength(0);
    } finally {
      await client.query("reset role");
      await client.query("select set_config('test.auth_uid', '', false)");
    }
  });
});

// ---------------------------------------------------------------------------
// Main loop: tags, check-in, correction, rest, tasks (backlog #2)
// ---------------------------------------------------------------------------

describe("signed-in loop", () => {
  test("tag matching drives Momentum; corrections and rest recompute it; a tagged task credits every watching goal once", async () => {
    // Habit exists from Sep 22 so yesterday is a scheduled, correctable day.
    setSystemTime("2026-09-22T15:00:00.000Z");
    signInAs(newPlayerId());
    const goal = await actions.createGoal({
      title: "Run a 10K",
      watchedTags: [" Fitness "],
    });
    const secondGoal = await actions.createGoal({
      title: "Move more",
      watchedTags: ["fitness"],
    });
    const habit = await actions.createHabit({
      title: "Morning run",
      tags: ["FITNESS"],
      effort: "small",
      schedule: { kind: "daily" },
    });
    const task = await actions.createTask({
      title: "Book the race",
      tags: ["fitness"],
      effort: "medium",
      dueDate: null,
    });

    setSystemTime(NOW);
    const seeded = await view();
    expect(seeded.state.goals[0].watchedTags).toEqual(["fitness"]);
    expect(seeded.state.habits[0].tags).toEqual(["fitness"]);
    // Closed scheduled days (Sep 22–23) synthesize misses before any
    // check-in: 0 of 2, flagged for a restart affordance, never a bare 0%.
    expect(momentumOf(seeded, goal.id)).toMatchObject({
      score: 0,
      evidence: { met: 0, total: 2 },
      restartRecommended: true,
    });

    // Live credit today still leaves the two closed misses in the window.
    await actions.setOccurrence({
      habitId: habit.id,
      date: TODAY,
      metCount: 1,
    });
    await actions.setOccurrence({
      habitId: habit.id,
      date: YESTERDAY,
      metCount: 0,
    });
    let current = await view();
    expect(momentumOf(current, goal.id)).toMatchObject({
      score: 33,
      evidence: { met: 1, total: 3 },
    });

    // Correction inside the window flips the miss; outside it locks.
    await actions.setOccurrence({
      habitId: habit.id,
      date: YESTERDAY,
      metCount: 1,
    });
    await expect(
      actions.setOccurrence({ habitId: habit.id, date: TOO_OLD, metCount: 1 }),
    ).rejects.toThrow(/correction window/i);
    current = await view();
    expect(momentumOf(current, goal.id)).toMatchObject({
      score: 67,
      evidence: { met: 2, total: 3 },
    });

    // Rest drops yesterday from the denominator (Sep 22's miss remains).
    await actions.setRest({ habitId: habit.id, date: YESTERDAY });
    current = await view();
    expect(momentumOf(current, goal.id)).toMatchObject({
      score: 50,
      evidence: { met: 1, total: 2 },
    });

    // A completed tagged task is exactly one met period for EVERY watcher:
    // both goals gain precisely +1 met / +1 total, nothing more.
    const secondBefore = momentumOf(current, secondGoal.id);
    await actions.completeTaskAction({ taskId: task.id });
    current = await view();
    expect(momentumOf(current, goal.id)).toMatchObject({
      score: 67,
      evidence: { met: 2, total: 3 },
    });
    const secondAfter = momentumOf(current, secondGoal.id);
    expect(secondAfter.evidence).toEqual({
      met: secondBefore.evidence.met + 1,
      total: secondBefore.evidence.total + 1,
    });
  });

  test("XP is permanent: corrections, rest, reopen, and re-completion never remove or double-pay it", async () => {
    signInAs(newPlayerId());
    await actions.createGoal({ title: "Fit", watchedTags: ["fitness"] });
    const habit = await actions.createHabit({
      title: "Run",
      tags: ["fitness"],
      effort: "small",
      schedule: { kind: "daily" },
    });
    const task = await actions.createTask({
      title: "Race",
      tags: ["fitness"],
      effort: "medium",
      dueDate: null,
    });
    expect((await view()).xp).toBe(0);

    await actions.setOccurrence({
      habitId: habit.id,
      date: TODAY,
      metCount: 1,
    });
    expect((await view()).xp).toBe(5);
    // Idempotent check-in pays once.
    await actions.setOccurrence({
      habitId: habit.id,
      date: TODAY,
      metCount: 1,
    });
    expect((await view()).xp).toBe(5);
    // Correcting back to a miss, then to rest, keeps the paid XP.
    await actions.setOccurrence({
      habitId: habit.id,
      date: TODAY,
      metCount: 0,
    });
    expect((await view()).xp).toBe(5);
    await actions.setRest({ habitId: habit.id, date: TODAY });
    expect((await view()).xp).toBe(5);

    await actions.completeTaskAction({ taskId: task.id });
    expect((await view()).xp).toBe(15);
    await actions.reopenTaskAction({ taskId: task.id });
    expect((await view()).xp).toBe(15);
    await actions.completeTaskAction({ taskId: task.id });
    expect((await view()).xp).toBe(15);
  });
});

// ---------------------------------------------------------------------------
// Cross-player ownership: another player cannot read or mutate A's rows
// ---------------------------------------------------------------------------

describe("cross-player ownership", () => {
  test("B's view and mutations never touch A's rows", async () => {
    const a = newPlayerId();
    signInAs(a);
    const campaign = await actions.createCampaign({
      title: "A season",
      lengthDays: 30,
    });
    const goal = await actions.createGoal({
      title: "A goal",
      watchedTags: ["fitness"],
    });
    const habit = await actions.createHabit({
      title: "A habit",
      tags: ["fitness"],
      effort: "medium",
      schedule: { kind: "daily" },
    });
    const task = await actions.createTask({
      title: "A task",
      tags: ["fitness"],
      effort: "small",
      dueDate: null,
    });

    signInAs(newPlayerId());
    const bView = await view();
    expect(bView.playerId).not.toBe(a);
    expect(bView.state.goals).toEqual([]);
    expect(bView.state.habits).toEqual([]);
    expect(bView.state.tasks).toEqual([]);
    expect(bView.state.campaigns).toEqual([]);

    await expect(
      actions.setOccurrence({ habitId: habit.id, date: TODAY, metCount: 1 }),
    ).rejects.toThrow(/not found/i);
    await expect(
      actions.updateGoal({
        goalId: goal.id,
        title: "Hijacked",
        watchedTags: [],
        metric: null,
        targetDate: null,
        campaignId: null,
      }),
    ).rejects.toThrow(/not found/i);
    await expect(
      actions.completeTaskAction({ taskId: task.id }),
    ).rejects.toThrow(/not found/i);
    await expect(actions.archiveHabit({ habitId: habit.id })).rejects.toThrow(
      /not found/i,
    );
    await expect(
      actions.completeCampaign({ campaignId: campaign.id }),
    ).rejects.toThrow(/not found/i);

    const bExport = await accountActions.exportPlayerData();
    expect(bExport.goals.map((g) => g.id)).not.toContain(goal.id);
    expect(bExport.habits.map((h) => h.id)).not.toContain(habit.id);

    signInAs(a);
    const aView = await view();
    expect(aView.state.goals[0].title).toBe("A goal");
    expect(aView.state.habits[0].archivedAt ?? null).toBeNull();
    expect(aView.state.tasks[0].completedAt).toBeNull();
    expect(aView.state.campaigns[0].status).toBe("active");
    expect(aView.state.occurrences).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Offline replay: queuedAt conflict resolution (latest action wins)
// ---------------------------------------------------------------------------

describe("queued replay", () => {
  test("stale queued edits are ignored; newer queued edits win (occurrence, rest, task)", async () => {
    // Real clock for this test: queuedAt and row updated_at share a domain.
    vi.useRealTimers();
    signInAs(newPlayerId());
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      calendar: "iso8601",
    }).format(new Date());
    const habit = await actions.createHabit({
      title: "Run",
      tags: ["fitness"],
      effort: "small",
      schedule: { kind: "daily" },
    });
    const task = await actions.createTask({
      title: "Race",
      tags: ["fitness"],
      effort: "small",
      dueDate: null,
    });
    const tOld = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const tMid = new Date(Date.now() - 3_600_000).toISOString();
    const occurrence = async () =>
      (await view()).state.occurrences.find((o) => o.habitId === habit.id);

    await actions.setOccurrence({
      habitId: habit.id,
      date: today,
      metCount: 1,
      queuedAt: tMid,
    });
    await actions.setOccurrence({
      habitId: habit.id,
      date: today,
      metCount: 0,
      queuedAt: tOld,
    });
    expect(await occurrence()).toMatchObject({ metCount: 1, isRest: false });

    await actions.setOccurrence({
      habitId: habit.id,
      date: today,
      metCount: 0,
      queuedAt: new Date().toISOString(),
    });
    expect(await occurrence()).toMatchObject({ metCount: 0, isRest: false });

    await actions.setRest({ habitId: habit.id, date: today, queuedAt: tMid });
    expect(await occurrence()).toMatchObject({ isRest: false });
    await actions.setRest({
      habitId: habit.id,
      date: today,
      queuedAt: new Date().toISOString(),
    });
    expect(await occurrence()).toMatchObject({ isRest: true });

    await actions.completeTaskAction({
      taskId: task.id,
      queuedAt: new Date().toISOString(),
    });
    await actions.reopenTaskAction({ taskId: task.id, queuedAt: tOld });
    expect((await view()).state.tasks[0].completedAt).not.toBeNull();
    await actions.reopenTaskAction({
      taskId: task.id,
      queuedAt: new Date().toISOString(),
    });
    expect((await view()).state.tasks[0].completedAt).toBeNull();
  });

  test("an older queuedAt cannot bypass the server correction-window lock", async () => {
    // Habit exists from Sep 20; at Sep 24 the editable window is
    // Sep 22..24, so a Sep 21 edit queued on Sep 21 ("when it was legal")
    // must still reject when replayed now — the lock is server-side by
    // local date, never by client timestamp.
    setSystemTime("2026-09-20T15:00:00.000Z");
    signInAs(newPlayerId());
    const habit = await actions.createHabit({
      title: "Run",
      tags: ["fitness"],
      effort: "small",
      schedule: { kind: "daily" },
    });
    setSystemTime(NOW);

    const queuedWhenLegal = "2026-09-21T10:00:00.000Z";
    await expect(
      actions.setOccurrence({
        habitId: habit.id,
        date: "2026-09-21",
        metCount: 1,
        queuedAt: queuedWhenLegal,
      }),
    ).rejects.toThrow(/correction window/i);
    await expect(
      actions.setRest({
        habitId: habit.id,
        date: "2026-09-21",
        queuedAt: queuedWhenLegal,
      }),
    ).rejects.toThrow(/correction window/i);

    // The same older queuedAt inside the window applies normally, proving
    // the rejection above is the date lock, not queuedAt handling.
    await actions.setOccurrence({
      habitId: habit.id,
      date: YESTERDAY,
      metCount: 1,
      queuedAt: queuedWhenLegal,
    });
    const current = await view();
    expect(
      current.state.occurrences.filter((o) => o.habitId === habit.id),
    ).toEqual([expect.objectContaining({ date: YESTERDAY, metCount: 1 })]);
  });
});

// ---------------------------------------------------------------------------
// Goals and campaigns (backlog #4, #5, #9)
// ---------------------------------------------------------------------------

describe("goals and campaigns", () => {
  test("campaign span, goal metric/targetDate/campaign, updateGoal null contract, complete/extend/archive", async () => {
    signInAs(newPlayerId());
    const campaign = await actions.createCampaign({
      title: "Autumn push",
      lengthDays: 30,
    });
    expect(campaign.startAt).toBe(TODAY);
    expect(
      (Date.parse(campaign.endAt) - Date.parse(campaign.startAt)) / 86_400_000,
    ).toBe(30);

    const goal = await actions.createGoal({
      title: "Run a 10K",
      watchedTags: ["fitness"],
      metric: { target: 10, current: 4, unit: "runs" },
      targetDate: "2026-12-24",
      campaignId: campaign.id,
    });
    let current = await view();
    const seededGoal = current.state.goals.find((g) => g.id === goal.id);
    expect(seededGoal?.metric).toEqual({
      target: 10,
      current: 4,
      unit: "runs",
    });
    expect(seededGoal?.campaignId).toBe(campaign.id);
    expect(
      computePace(seededGoal!, { now: new Date(), timezone: current.timezone }),
    ).not.toBeNull();

    // Clearing metric/date/campaign removes Pace (both are required).
    await actions.updateGoal({
      goalId: goal.id,
      title: "Run a 10K, gently",
      watchedTags: ["reading"],
      metric: null,
      targetDate: null,
      campaignId: null,
    });
    current = await view();
    const cleared = current.state.goals.find((g) => g.id === goal.id);
    expect(cleared?.title).toBe("Run a 10K, gently");
    expect(cleared?.watchedTags).toEqual(["reading"]);
    expect(cleared?.metric ?? null).toBeNull();
    expect(cleared?.targetDate ?? null).toBeNull();
    expect(cleared?.campaignId ?? null).toBeNull();
    expect(
      computePace(cleared!, { now: new Date(), timezone: current.timezone }),
    ).toBeNull();

    await actions.completeCampaign({ campaignId: campaign.id });
    current = await view();
    expect(
      current.state.campaigns.find((c) => c.id === campaign.id)?.status,
    ).toBe("ended");
    // Goals and their history persist after the campaign ends.
    expect(current.state.goals.map((g) => g.id)).toContain(goal.id);

    await actions.extendCampaign({
      campaignId: campaign.id,
      newEndAt: "2026-12-31",
    });
    current = await view();
    expect(
      current.state.campaigns.find((c) => c.id === campaign.id),
    ).toMatchObject({ status: "active", endAt: "2026-12-31" });

    await actions.archiveCampaign({ campaignId: campaign.id });
    current = await view();
    expect(
      current.state.campaigns.find((c) => c.id === campaign.id)?.status,
    ).toBe("archived");
  });

  test("updateGoal rejects an invalid campaignId cleanly before touching goals or campaigns", async () => {
    const userId = newPlayerId();
    signInAs(userId);
    await view(); // lazily create the profile first
    const goal = await actions.createGoal({
      title: "Run a 10K",
      watchedTags: ["fitness"],
    });

    const updateSpy = vi.spyOn(db, "update");
    try {
      for (const bad of [
        "",
        123 as unknown as string,
        undefined as unknown as string,
      ]) {
        await expect(
          actions.updateGoal({
            goalId: goal.id,
            title: "Changed title",
            watchedTags: ["reading"],
            metric: null,
            targetDate: null,
            campaignId: bad,
          }),
        ).rejects.toThrow("Campaign id must be a non-empty string");
      }

      // Even for a nonexistent goal id, campaignId validation fires before
      // the goal SELECT (which would otherwise throw "Goal not found").
      await expect(
        actions.updateGoal({
          goalId: "missing-goal",
          title: "Changed title",
          watchedTags: [],
          metric: null,
          targetDate: null,
          campaignId: "",
        }),
      ).rejects.toThrow("Campaign id must be a non-empty string");

      expect(updateSpy).not.toHaveBeenCalled();
    } finally {
      updateSpy.mockRestore();
    }

    const stored = await db
      .select()
      .from(schema.goals)
      .where(eq(schema.goals.userId, userId));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: goal.id,
      title: "Run a 10K",
      watchedTags: ["fitness"],
      campaignId: null,
    });
  });
});

// ---------------------------------------------------------------------------
// Habit editing, archiving, schedule history, weekly storage (backlog #8, #3)
// ---------------------------------------------------------------------------

function dayBeforeIso(dayKey: string): string {
  return new Date(Date.parse(`${dayKey}T00:00:00.000Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
}

describe("habit editing and archiving", () => {
  test("updateHabit edits fields and applies the new schedule forward only", async () => {
    // Created Sep 22 so the daily era has days before the Sep 24 edit.
    setSystemTime("2026-09-22T15:00:00.000Z");
    signInAs(newPlayerId());
    const habit = await actions.createHabit({
      title: "Run",
      tags: ["fitness"],
      effort: "small",
      schedule: { kind: "daily" },
    });
    setSystemTime(NOW);

    await actions.updateHabit({
      habitId: habit.id,
      title: "Run club",
      tags: [" Fitness ", "club"],
      effort: "major",
      schedule: { kind: "weekdays", days: [4] },
    });

    const current = await view();
    const edited = current.state.habits.find((h) => h.id === habit.id);
    expect(edited?.title).toBe("Run club");
    expect(edited?.tags).toEqual(["fitness", "club"]);
    expect(edited?.effort).toBe("major");
    expect(edited?.schedule).toEqual({ kind: "weekdays", days: [4] });

    const history = edited?.scheduleHistory ?? [];
    const latest = history[history.length - 1];
    expect(latest?.schedule).toEqual({ kind: "weekdays", days: [4] });
    expect(scheduleForDay(edited!, latest.from)).toEqual({
      kind: "weekdays",
      days: [4],
    });
    expect(scheduleForDay(edited!, dayBeforeIso(latest.from))).toEqual({
      kind: "daily",
    });
  });

  test("archiving excludes the habit from its first excluded day but preserves pre-archive credit", async () => {
    // Created Sep 23: its only closed active day before the Sep 24 archive.
    setSystemTime("2026-09-23T15:00:00.000Z");
    signInAs(newPlayerId());
    const goal = await actions.createGoal({
      title: "Fit",
      watchedTags: ["fitness"],
    });
    const habit = await actions.createHabit({
      title: "Run",
      tags: ["fitness"],
      effort: "small",
      schedule: { kind: "daily" },
    });
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-23",
      metCount: 1,
    });

    setSystemTime(NOW);
    await actions.archiveHabit({ habitId: habit.id });

    const current = await view();
    const archived = current.state.habits.find((h) => h.id === habit.id);
    expect(archived).toBeDefined();
    expect(archived?.archivedAt).toBeTruthy();
    expect(isScheduledOn(archived!, archived!.archivedAt!)).toBe(false);
    expect(isScheduledOn(archived!, dayBeforeIso(archived!.archivedAt!))).toBe(
      true,
    );
    expect(momentumOf(current, goal.id)).toMatchObject({
      score: 100,
      evidence: { met: 1, total: 1 },
    });
  });

  test("times-per-week stores daily entries and the engine aggregates them into the closed week", async () => {
    setSystemTime("2026-09-14T15:00:00.000Z");
    signInAs(newPlayerId());
    const goal = await actions.createGoal({
      title: "Fit",
      watchedTags: ["fitness"],
    });
    const habit = await actions.createHabit({
      title: "Gym",
      tags: ["fitness"],
      effort: "medium",
      schedule: { kind: "times-per-week", count: 2 },
    });
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-14",
      metCount: 1,
    });
    setSystemTime("2026-09-16T15:00:00.000Z");
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-16",
      metCount: 1,
    });

    setSystemTime(NOW);
    const current = await view();
    const stored = current.state.occurrences
      .filter((o) => o.habitId === habit.id)
      .sort((x, y) => x.date.localeCompare(y.date));
    expect(stored.map((o) => o.date)).toEqual(["2026-09-14", "2026-09-16"]);
    // Daily entries carry the weekly count; the engine aggregates metCounts.
    expect(stored.every((o) => o.targetCount === 2)).toBe(true);
    expect(momentumOf(current, goal.id)).toMatchObject({
      score: 100,
      evidence: { met: 2, total: 2 },
    });
  });

  test("weekly XP pays once per distinct logged day and never twice for the same day", async () => {
    setSystemTime("2026-09-14T15:00:00.000Z");
    signInAs(newPlayerId());
    const habit = await actions.createHabit({
      title: "Gym",
      tags: ["fitness"],
      effort: "medium",
      schedule: { kind: "times-per-week", count: 2 },
    });
    expect((await view()).xp).toBe(0);

    // First actual completion (Sep 14): one medium award.
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-14",
      metCount: 1,
    });
    expect((await view()).xp).toBe(10);
    // Correction of the same day — even away to a miss and back — never
    // pays a second award for that day (XP is permanent and once-only).
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-14",
      metCount: 1,
    });
    expect((await view()).xp).toBe(10);
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-14",
      metCount: 0,
    });
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-14",
      metCount: 1,
    });
    expect((await view()).xp).toBe(10);

    // A second distinct logged day is a second actual completion: the
    // second once-only award, again without same-day doubling.
    setSystemTime("2026-09-16T15:00:00.000Z");
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-16",
      metCount: 1,
    });
    expect((await view()).xp).toBe(20);
    await actions.setOccurrence({
      habitId: habit.id,
      date: "2026-09-16",
      metCount: 1,
    });
    expect((await view()).xp).toBe(20);
  });
});

// ---------------------------------------------------------------------------
// Profile settings persistence (backlog #3 surface)
// ---------------------------------------------------------------------------

describe("profile settings", () => {
  test("display name, timezone, week start, and theme persist to the view", async () => {
    signInAs(newPlayerId());
    await view(); // lazily create the profile first
    await actions.updateProfile({
      displayName: "Ada",
      timezone: "Asia/Singapore",
      weekStart: 0,
      theme: "dark",
    });

    const current = await view();
    expect(current.displayName).toBe("Ada");
    expect(current.timezone).toBe("Asia/Singapore");
    expect(current.weekStart).toBe(0);
    expect(current.theme).toBe("dark");
  });
});

// ---------------------------------------------------------------------------
// One-shot setup (completeSetup): upfront validation + no orphan goals
// ---------------------------------------------------------------------------

describe("completeSetup", () => {
  test("creates a goal and daily habit in an active campaign with normalized tags in one call", async () => {
    signInAs(newPlayerId());
    const campaign = await actions.createCampaign({
      title: "Autumn push",
      lengthDays: 30,
    });

    const created = await actions.completeSetup({
      goalTitle: "  Run a 10K  ",
      tags: [" Fitness ", "RUN", "fitness"],
      campaignId: campaign.id,
      action: { kind: "habit", title: "  Morning run  " },
    });

    expect(created.goal).toMatchObject({
      title: "Run a 10K",
      watchedTags: ["fitness", "run"],
      campaignId: campaign.id,
      createdAt: TODAY,
    });
    if (!("habit" in created) || !created.habit) {
      throw new Error("Expected completeSetup to return a habit");
    }
    expect(created.habit).toMatchObject({
      title: "Morning run",
      tags: ["fitness", "run"],
      effort: "medium",
      schedule: { kind: "daily" },
      scheduleHistory: [{ from: TODAY, schedule: { kind: "daily" } }],
      createdAt: TODAY,
    });

    const goalRows = await db.select().from(schema.goals);
    const habitRows = await db.select().from(schema.habits);
    expect(goalRows).toHaveLength(1);
    expect(goalRows[0].campaignId).toBe(campaign.id);
    expect(habitRows).toHaveLength(1);
    expect(habitRows[0].id).toBe(created.habit.id);

    const current = await view();
    expect(current.state.goals.map((g) => g.campaignId)).toEqual([campaign.id]);
    expect(current.state.habits.map((h) => h.title)).toEqual(["Morning run"]);
  });

  test("rejects an action title over 200 chars upfront and leaves no orphan goal", async () => {
    const userId = newPlayerId();
    signInAs(userId);
    const campaign = await actions.createCampaign({
      title: "Autumn push",
      lengthDays: 30,
    });

    await expect(
      actions.completeSetup({
        goalTitle: "Run a 10K",
        tags: ["fitness"],
        campaignId: campaign.id,
        action: { kind: "habit", title: "a".repeat(201) },
      }),
    ).rejects.toThrow(/200 characters or fewer/i);

    expect(await db.select().from(schema.goals)).toEqual([]);
    expect(await db.select().from(schema.habits)).toEqual([]);
    expect(await db.select().from(schema.tasks)).toEqual([]);
    const current = await view();
    expect(current.state.goals).toEqual([]);
    expect(current.state.habits).toEqual([]);
  });

  test("rejects an invalid action kind upfront and leaves zero goals, habits, and tasks", async () => {
    signInAs(newPlayerId());

    await expect(
      actions.completeSetup({
        goalTitle: "Run a 10K",
        tags: ["fitness"],
        action: {
          kind: "quest" as unknown as "habit",
          title: "Slay a dragon",
        },
      }),
    ).rejects.toThrow(/action kind/i);

    expect(await db.select().from(schema.goals)).toEqual([]);
    expect(await db.select().from(schema.habits)).toEqual([]);
    expect(await db.select().from(schema.tasks)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Export + typed-confirmation deletion (ephemeral PGlite fixture ONLY)
// ---------------------------------------------------------------------------

describe("export and account deletion", () => {
  test("export contains every owned row type; only the typed DELETE token deletes, scoped to the caller", async () => {
    const a = newPlayerId();
    signInAs(a);
    const campaign = await actions.createCampaign({
      title: "Season",
      lengthDays: 60,
    });
    const goal = await actions.createGoal({
      title: "Fit",
      watchedTags: ["fitness"],
      campaignId: campaign.id,
    });
    const habit = await actions.createHabit({
      title: "Run",
      tags: ["fitness"],
      effort: "medium",
      schedule: { kind: "daily" },
    });
    const task = await actions.createTask({
      title: "Race",
      tags: ["fitness"],
      effort: "small",
      dueDate: null,
    });
    await actions.setOccurrence({
      habitId: habit.id,
      date: TODAY,
      metCount: 1,
    });

    // A second player whose rows must survive and never leak into A's export.
    const b = newPlayerId();
    signInAs(b);
    const bGoal = await actions.createGoal({
      title: "B goal",
      watchedTags: ["other"],
    });

    signInAs(a);
    const exported = await accountActions.exportPlayerData();
    expect(Number.isNaN(Date.parse(exported.exportedAt))).toBe(false);
    expect(exported.profile.timezone).toBe("UTC");
    expect(exported.campaigns.map((r) => r.id)).toContain(campaign.id);
    expect(exported.goals.map((r) => r.id)).toContain(goal.id);
    expect(exported.goals.map((r) => r.id)).not.toContain(bGoal.id);
    expect(exported.habits.map((r) => r.id)).toContain(habit.id);
    expect(exported.tasks.map((r) => r.id)).toContain(task.id);
    expect(exported.occurrences.length).toBeGreaterThanOrEqual(1);
    expect(() => JSON.stringify(exported)).not.toThrow();

    // Wrong token: rejects server-side and deletes nothing.
    await expect(
      accountActions.deleteAccount({ confirmationToken: "delete" }),
    ).rejects.toThrow(/DELETE/);
    expect(
      (
        await db
          .select()
          .from(schema.profiles)
          .where(eq(schema.profiles.userId, a))
      ).length,
    ).toBe(1);

    // Signed out: even the correct token cannot delete.
    signInAs(null);
    await expect(
      accountActions.deleteAccount({ confirmationToken: "DELETE" }),
    ).rejects.toThrow(/sign-in/i);

    // Correct token: caller rows cascade away; the other player is intact.
    signInAs(a);
    await expect(
      accountActions.deleteAccount({ confirmationToken: "DELETE" }),
    ).resolves.toEqual({ deleted: true });
    expect(
      await db
        .select()
        .from(schema.profiles)
        .where(eq(schema.profiles.userId, a)),
    ).toEqual([]);
    expect(
      await db.select().from(schema.goals).where(eq(schema.goals.userId, a)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.occurrences)
        .where(eq(schema.occurrences.userId, a)),
    ).toEqual([]);

    signInAs(b);
    expect((await view()).state.goals.map((g) => g.id)).toEqual([bGoal.id]);
  });
});
