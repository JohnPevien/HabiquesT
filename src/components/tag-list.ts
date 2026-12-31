import { normalizeTag } from "@/lib/engine";

/**
 * The one tag-input parser shared by the goal forms and the setup wizard:
 * "#Fitness fitness" → ["fitness"] — leading hashes stripped, then
 * engine-normalized (trimmed, case-folded, ≤30 chars), deduped in order.
 */
export function parseTagList(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    const cleaned = token.replace(/^#+/, "");
    if (!cleaned) continue;
    const tag = normalizeTag(cleaned);
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}
