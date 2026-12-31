"use client";

// Campaign lifecycle (backlog #5): countdowns, extend, complete early,
// archive, and creation. Ended campaigns (todayKey >= endAt — endAt is
// the first excluded day) are read-only except for extending; extending
// must move the end forward beyond BOTH today and the current end date.

import { useEffect, useRef, useState, useTransition } from "react";
import type * as React from "react";
import { Plus } from "lucide-react";

import {
  archiveCampaign,
  completeCampaign,
  createCampaign,
  extendCampaign,
} from "@/app/actions";
import {
  campaignDaysLabel,
  effectiveCampaignStatus,
} from "@/components/campaign-status";
import {
  ConfirmControls,
  FormError,
  readableError,
  selectInputClass,
  textInputClass,
} from "@/components/form-controls";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Campaign } from "@/lib/engine";
import type { ModeCopy } from "@/lib/modes";

export function CampaignCard({
  campaign,
  todayKey,
}: {
  campaign: Campaign;
  todayKey: string;
}) {
  const status = effectiveCampaignStatus(campaign, todayKey);
  const [newEndAt, setNewEndAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"complete" | "archive" | null>(
    null,
  );
  const [pending, startTransition] = useTransition();
  const completeButtonRef = useRef<HTMLButtonElement>(null);
  const archiveButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<"complete" | "archive" | null>(null);

  useEffect(() => {
    if (confirming === null && returnFocusRef.current) {
      const target =
        returnFocusRef.current === "complete"
          ? completeButtonRef.current
          : archiveButtonRef.current;
      returnFocusRef.current = null;
      target?.focus();
    }
  }, [confirming]);

  function extend(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!newEndAt) {
      setError("Choose a new end date.");
      return;
    }
    if (newEndAt <= todayKey || newEndAt <= campaign.endAt) {
      setError(
        `New end date must be after today and after the current end date (${campaign.endAt}).`,
      );
      return;
    }
    startTransition(async () => {
      try {
        await extendCampaign({ campaignId: campaign.id, newEndAt });
        setNewEndAt("");
      } catch (e) {
        setError(
          readableError(e, "Could not extend this campaign. Try again."),
        );
      }
    });
  }

  function runConfirmed(kind: "complete" | "archive") {
    setError(null);
    startTransition(async () => {
      try {
        if (kind === "complete") {
          await completeCampaign({ campaignId: campaign.id });
        } else {
          await archiveCampaign({ campaignId: campaign.id });
        }
        setConfirming(null);
      } catch (e) {
        setError(
          readableError(
            e,
            kind === "complete"
              ? "Could not complete this campaign. Try again."
              : "Could not archive this campaign. Try again.",
          ),
        );
      }
    });
  }

  return (
    <li className="rounded-xl border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{campaign.title}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {campaign.lengthDays}-day · {campaign.startAt} to {campaign.endAt} ·{" "}
            {campaignDaysLabel(campaign, todayKey)}
          </p>
        </div>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
          {status === "active"
            ? "Active"
            : status === "ended"
              ? "Ended"
              : "Archived"}
        </span>
      </div>

      {status !== "archived" ? (
        <div className="mt-3 space-y-3">
          <form onSubmit={extend} className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <label
                htmlFor={`extend-end-${campaign.id}`}
                className="mb-1 block text-xs font-medium"
              >
                New end date
              </label>
              <input
                id={`extend-end-${campaign.id}`}
                aria-label={`New end date for ${campaign.title}`}
                type="date"
                value={newEndAt}
                onChange={(e) => setNewEndAt(e.target.value)}
                disabled={pending}
                className={textInputClass}
              />
            </div>
            <button
              type="submit"
              disabled={pending || !newEndAt}
              aria-label={`Extend ${campaign.title}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Extend
            </button>
          </form>

          {status === "active" && confirming === null ? (
            <div className="flex flex-wrap gap-2">
              <Button
                ref={completeButtonRef}
                variant="outline"
                size="sm"
                aria-label={`Complete ${campaign.title} early`}
                onPress={() => setConfirming("complete")}
              >
                Complete early
              </Button>
              <Button
                ref={archiveButtonRef}
                variant="ghost"
                size="sm"
                aria-label={`Archive ${campaign.title}`}
                onPress={() => setConfirming("archive")}
              >
                Archive
              </Button>
            </div>
          ) : null}

          {confirming === "complete" ? (
            <ConfirmControls
              prompt={`Complete “${campaign.title}” early? Goals in this campaign keep their history.`}
              confirmText="Complete early"
              confirmAriaLabel={`Confirm complete ${campaign.title} early`}
              cancelAriaLabel={`Cancel complete ${campaign.title}`}
              onConfirm={() => runConfirmed("complete")}
              onCancel={() => {
                returnFocusRef.current = "complete";
                setConfirming(null);
              }}
            />
          ) : null}
          {confirming === "archive" ? (
            <ConfirmControls
              prompt={`Archive “${campaign.title}”? It leaves your active campaigns; goals keep their history.`}
              confirmText="Archive campaign"
              confirmAriaLabel={`Confirm archive ${campaign.title}`}
              cancelAriaLabel={`Cancel archive ${campaign.title}`}
              onConfirm={() => runConfirmed("archive")}
              onCancel={() => {
                returnFocusRef.current = "archive";
                setConfirming(null);
              }}
            />
          ) : null}
          <FormError message={error} />
        </div>
      ) : null}
    </li>
  );
}

export function CreateCampaignForm({ mode }: { mode: ModeCopy }) {
  const [title, setTitle] = useState("");
  const [lengthDays, setLengthDays] = useState<"30" | "60" | "90">("30");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    setError(null);
    startTransition(async () => {
      try {
        await createCampaign({
          title: title.trim(),
          lengthDays: Number(lengthDays) as 30 | 60 | 90,
        });
        setTitle("");
        setLengthDays("30");
      } catch (e) {
        setError(
          readableError(e, "Could not create this campaign. Try again."),
        );
      }
    });
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 rounded-xl border border-dashed p-4"
    >
      <h3 className="mb-3 text-sm font-semibold">
        Start a new {mode.campaign.toLowerCase()}
      </h3>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <div>
          <label
            htmlFor="new-campaign-title"
            className="mb-1 block text-sm font-medium"
          >
            Campaign title
          </label>
          <input
            id="new-campaign-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={`${mode.campaign} name`}
            disabled={pending}
            className={textInputClass}
          />
        </div>
        <div>
          <label
            htmlFor="new-campaign-length"
            className="mb-1 block text-sm font-medium"
          >
            Campaign length
          </label>
          <select
            id="new-campaign-length"
            value={lengthDays}
            onChange={(e) =>
              setLengthDays(e.target.value as "30" | "60" | "90")
            }
            disabled={pending}
            className={selectInputClass}
          >
            <option value="30">30 days</option>
            <option value="60">60 days</option>
            <option value="90">90 days</option>
          </select>
        </div>
        <button
          type="submit"
          disabled={pending || !title.trim()}
          className={buttonVariants({ size: "sm" })}
        >
          <Plus aria-hidden className="size-3.5" /> Create campaign
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}
