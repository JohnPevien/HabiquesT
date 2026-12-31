"use client";

// Setup wizard — 4 steps (ADR Q41): mode → campaign (skippable) → one goal →
// one habit or task. Runs after sign-in; every choice syncs immediately.
// Shown when the player has no goals AND no habits (first run).
// Choices are native radios (arrow keys work natively and via the handler
// below); submitting disables advancing so nothing submits twice,
// failures surface as alerts with all entries preserved, and focus moves
// to the next step's first control on advance.

import { useEffect, useRef, useState } from "react";
import type * as React from "react";
import { ArrowRight, SkipForward } from "lucide-react";

import { completeSetup, createCampaign, updateProfile } from "@/app/actions";
import { parseTagList } from "@/components/tag-list";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ModeId } from "@/lib/modes";
import { MODES, MODE_IDS } from "@/lib/modes";
import { cn } from "@/lib/utils";

const STEP_DESCRIPTIONS = [
  "choose your world",
  "pick a campaign",
  "name one goal",
  "add one action",
] as const;

const CAMPAIGN_LENGTHS = [30, 60, 90] as const;
const ACTION_KINDS = ["habit", "task"] as const;

/** Arrow/Home/End navigation for a native radio group; null = not a nav key. */
function nextRadioIndex(
  event: React.KeyboardEvent,
  index: number,
  count: number,
): number | null {
  let next: number | null = null;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    next = (index + 1) % count;
  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    next = (index - 1 + count) % count;
  } else if (event.key === "Home") {
    next = 0;
  } else if (event.key === "End") {
    next = count - 1;
  }
  if (next !== null) event.preventDefault();
  return next;
}

function readableError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function SetupWizard() {
  const [step, setStep] = useState(0); // 0 mode · 1 campaign · 2 goal · 3 action
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<ModeId>("rpg");
  const [campaignLength, setCampaignLength] = useState<30 | 60 | 90>(30);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [goalTitle, setGoalTitle] = useState("");
  const [goalTag, setGoalTag] = useState("");
  const [actionTitle, setActionTitle] = useState("");
  const [actionIsHabit, setActionIsHabit] = useState(true);
  const modeRadioRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lengthRadioRefs = useRef<Array<HTMLInputElement | null>>([]);
  const actionRadioRefs = useRef<Array<HTMLInputElement | null>>([]);
  const goalInputRef = useRef<HTMLInputElement>(null);
  const prevStepRef = useRef(0);

  const modeCopy = MODES[mode];

  // Move focus to the next step's first control when advancing.
  useEffect(() => {
    if (prevStepRef.current === step) return;
    prevStepRef.current = step;
    if (step === 1) {
      lengthRadioRefs.current[
        CAMPAIGN_LENGTHS.indexOf(campaignLength)
      ]?.focus();
    } else if (step === 2) {
      goalInputRef.current?.focus();
    } else if (step === 3) {
      actionRadioRefs.current[actionIsHabit ? 0 : 1]?.focus();
    }
  }, [step, campaignLength, actionIsHabit]);

  async function finish() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      // One normalized tag list shared by the goal and its first action,
      // so the action moves the goal from day one. The server action
      // validates upfront and creates the goal + action together (cleaning
      // up on failure), so a retry safely re-submits the same entries.
      const normalized = parseTagList(goalTag);
      const tags = normalized.length ? normalized : ["general"];
      await completeSetup({
        goalTitle: goalTitle.trim(),
        tags,
        ...(campaignId ? { campaignId } : {}),
        action: actionIsHabit
          ? {
              kind: "habit",
              title: actionTitle.trim(),
              effort: "medium",
              schedule: { kind: "daily" },
            }
          : {
              kind: "task",
              title: actionTitle.trim(),
              effort: "small",
              dueDate: null,
            },
      });
    } catch (e) {
      setError(
        readableError(
          e,
          "Could not finish setup. Your entries are kept — try again.",
        ),
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-labelledby="wizard-h"
      className="mx-auto w-full max-w-xl rounded-2xl border bg-card p-6"
    >
      <h2 id="wizard-h" className="mb-1 text-xl font-bold">
        Set up your {MODES[mode].campaign.toLowerCase()}
      </h2>
      <p className="mb-6 text-sm text-muted-foreground">
        Step {step + 1} of 4 — {STEP_DESCRIPTIONS[step]}
      </p>
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}

      {step === 0 ? (
        <div className="grid gap-3">
          <fieldset>
            <legend className="sr-only">Choose your fantasy mode</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {MODE_IDS.map((id, i) => (
                <label
                  key={id}
                  className={cn(
                    "rounded-xl border p-4 transition-all has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                    mode === id
                      ? "border-primary bg-primary/10"
                      : "hover:bg-muted/50",
                  )}
                >
                  <input
                    type="radio"
                    name="wizard-mode"
                    value={id}
                    checked={mode === id}
                    disabled={submitting}
                    ref={(el) => {
                      modeRadioRefs.current[i] = el;
                    }}
                    onChange={() => setMode(id)}
                    onKeyDown={(e) => {
                      const next = nextRadioIndex(e, i, MODE_IDS.length);
                      if (next !== null) {
                        setMode(MODE_IDS[next]);
                        modeRadioRefs.current[next]?.focus();
                      }
                    }}
                    className="sr-only"
                  />
                  <span className="block text-sm font-semibold">
                    {MODES[id].label}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {MODES[id].tagline}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <Button
            variant="default"
            size="lg"
            isDisabled={submitting}
            onPress={async () => {
              if (submittingRef.current) return;
              submittingRef.current = true;
              setSubmitting(true);
              setError(null);
              try {
                await updateProfile({ mode });
                setSubmitting(false);
                setStep(1);
              } catch (e) {
                setSubmitting(false);
                setError(
                  readableError(e, "Could not save your mode. Try again."),
                );
              } finally {
                submittingRef.current = false;
              }
            }}
          >
            Enter {MODES[mode].label}{" "}
            <ArrowRight aria-hidden className="size-4" />
          </Button>
        </div>
      ) : null}

      {step === 1 ? (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            A {modeCopy.campaign.toLowerCase()} groups your{" "}
            {modeCopy.goals.toLowerCase()} under one arc. You can skip this and
            go straight to play.
          </p>
          <fieldset>
            <legend className="sr-only">Campaign length</legend>
            <div className="flex gap-2">
              {CAMPAIGN_LENGTHS.map((len, i) => (
                <label
                  key={len}
                  className={cn(
                    "flex-1 rounded-xl border p-3 text-center text-sm font-medium has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                    campaignLength === len
                      ? "border-primary bg-primary/10"
                      : "hover:bg-muted/50",
                  )}
                >
                  <input
                    type="radio"
                    name="wizard-campaign-length"
                    value={len}
                    checked={campaignLength === len}
                    disabled={submitting}
                    ref={(el) => {
                      lengthRadioRefs.current[i] = el;
                    }}
                    onChange={() => setCampaignLength(len)}
                    onKeyDown={(e) => {
                      const next = nextRadioIndex(
                        e,
                        i,
                        CAMPAIGN_LENGTHS.length,
                      );
                      if (next !== null) {
                        setCampaignLength(CAMPAIGN_LENGTHS[next]);
                        lengthRadioRefs.current[next]?.focus();
                      }
                    }}
                    className="sr-only"
                  />
                  {len} days
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex gap-2">
            <button
              type="button"
              aria-label="Skip campaign for now"
              disabled={submitting}
              onClick={() => {
                if (submittingRef.current) return;
                setError(null);
                setStep(2);
              }}
              className={cn(
                buttonVariants({ variant: "ghost", size: "lg" }),
                "flex-1",
              )}
            >
              <SkipForward aria-hidden className="size-4" /> Skip
            </button>
            <Button
              variant="default"
              size="lg"
              isDisabled={submitting}
              onPress={async () => {
                if (submittingRef.current) return;
                submittingRef.current = true;
                setSubmitting(true);
                setError(null);
                try {
                  const created = await createCampaign({
                    title: `${modeCopy.label} — ${campaignLength} days`,
                    lengthDays: campaignLength,
                  });
                  setCampaignId(created?.id ?? null);
                  setSubmitting(false);
                  setStep(2);
                } catch (e) {
                  setSubmitting(false);
                  setError(
                    readableError(
                      e,
                      "Could not start this campaign. Try again, or skip for now.",
                    ),
                  );
                } finally {
                  submittingRef.current = false;
                }
              }}
            >
              Start {campaignLength}-day {modeCopy.campaign.toLowerCase()}{" "}
              <ArrowRight aria-hidden className="size-4" />
            </Button>
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (submittingRef.current || !goalTitle.trim()) return;
            setError(null);
            setStep(3);
          }}
        >
          <label htmlFor="wizard-goal" className="text-sm font-medium">
            What do you want to achieve?
          </label>
          <input
            ref={goalInputRef}
            id="wizard-goal"
            maxLength={200}
            value={goalTitle}
            onChange={(e) => setGoalTitle(e.target.value)}
            placeholder="Run a 10K"
            className="h-9 rounded-lg border bg-input/30 px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <label htmlFor="wizard-tag" className="text-sm font-medium">
            Tag to watch{" "}
            <span className="font-normal text-muted-foreground">
              (actions with this tag move it)
            </span>
          </label>
          <input
            id="wizard-tag"
            value={goalTag}
            onChange={(e) => setGoalTag(e.target.value)}
            placeholder="fitness"
            className="h-9 rounded-lg border bg-input/30 px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <Button
            aria-label="Continue to action step"
            variant="default"
            size="lg"
            isDisabled={!goalTitle.trim() || submitting}
            type="submit"
          >
            Next <ArrowRight aria-hidden className="size-4" />
          </Button>
        </form>
      ) : null}

      {step === 3 ? (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!actionTitle.trim()) return;
            finish();
          }}
        >
          <p className="text-sm text-muted-foreground">
            One action to start.{" "}
            {actionIsHabit ? "Daily habit —" : "One-off task —"} tags connect it
            to “{goalTitle}”.
          </p>
          <fieldset>
            <legend className="sr-only">Action type</legend>
            <div className="flex gap-2">
              {ACTION_KINDS.map((kind, i) => (
                <label
                  key={kind}
                  className={cn(
                    "flex-1 rounded-xl border p-3 text-center text-sm font-medium has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                    actionIsHabit === (kind === "habit")
                      ? "border-primary bg-primary/10"
                      : "hover:bg-muted/50",
                  )}
                >
                  <input
                    type="radio"
                    name="wizard-action-type"
                    value={kind}
                    checked={actionIsHabit === (kind === "habit")}
                    disabled={submitting}
                    ref={(el) => {
                      actionRadioRefs.current[i] = el;
                    }}
                    onChange={() => setActionIsHabit(kind === "habit")}
                    onKeyDown={(e) => {
                      const next = nextRadioIndex(e, i, ACTION_KINDS.length);
                      if (next !== null) {
                        setActionIsHabit(ACTION_KINDS[next] === "habit");
                        actionRadioRefs.current[next]?.focus();
                      }
                    }}
                    className="sr-only"
                  />
                  {kind === "habit" ? "Recurring habit" : "One-off task"}
                </label>
              ))}
            </div>
          </fieldset>
          <label htmlFor="wizard-action" className="text-sm font-medium">
            {actionIsHabit ? "Daily habit" : "Task"} title
          </label>
          <input
            id="wizard-action"
            maxLength={200}
            value={actionTitle}
            onChange={(e) => setActionTitle(e.target.value)}
            placeholder={actionIsHabit ? "Morning run" : "Book race entry"}
            className="h-9 rounded-lg border bg-input/30 px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <Button
            variant="default"
            size="lg"
            isDisabled={!actionTitle.trim() || submitting}
            type="submit"
          >
            Begin your {modeCopy.campaign.toLowerCase()}
          </Button>
        </form>
      ) : null}
    </section>
  );
}
