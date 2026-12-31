"use client";

// Shared form primitives for the goal/campaign UI: field styling, readable
// server errors, and the two-step confirmation used before destructive or
// ending actions (delete goal, complete/archive campaign).

import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const textInputClass =
  "h-9 w-full rounded-lg border bg-input/30 px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
export const selectInputClass = cn(textInputClass, "appearance-none");

/** Error message text for an alert region; falls back when the server is mute. */
export function readableError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

/**
 * Two-step confirmation: nothing runs until the confirm control is
 * pressed. Focus lands on Cancel (the safe choice) when the prompt
 * opens; callers return focus to their trigger on cancellation.
 */
export function ConfirmControls({
  prompt,
  confirmText,
  confirmAriaLabel,
  cancelAriaLabel,
  onConfirm,
  onCancel,
}: {
  prompt: string;
  confirmText: string;
  confirmAriaLabel: string;
  cancelAriaLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground">{prompt}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="destructive"
          size="sm"
          aria-label={confirmAriaLabel}
          onPress={onConfirm}
        >
          {confirmText}
        </Button>
        <Button
          ref={cancelRef}
          variant="ghost"
          size="sm"
          aria-label={cancelAriaLabel}
          onPress={onCancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
