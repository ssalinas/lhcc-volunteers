import { z } from 'zod';

// Short free-text extras on an event ("Communion") or on one date ("Choir sings") that help
// schedulers but aren't a team or a role.
export const TAG_MAX_LENGTH = 40;
export const TAGS_MAX_COUNT = 10;

/** Trims, drops blanks and case-insensitive repeats; the first spelling wins. */
export function mergeTags(...lists: string[][]): string[] {
  const byKey = new Map<string, string>();
  for (const tag of lists.flat()) {
    const clean = tag.trim();
    if (clean && !byKey.has(clean.toLowerCase())) byKey.set(clean.toLowerCase(), clean);
  }
  return [...byKey.values()];
}

export const tagsSchema = z
  .array(z.string().trim().min(1).max(TAG_MAX_LENGTH))
  .max(TAGS_MAX_COUNT)
  .transform((tags) => mergeTags(tags));
