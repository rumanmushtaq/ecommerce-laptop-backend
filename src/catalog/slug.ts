/** "Creative Pro" → "creative-pro"; accents dropped; empty when nothing URL-safe is left. Max 76 chars (room for "-99"). */
export function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 76)
    .replace(/-+$/g, '')
}

/** The base slug, or base-2, base-3, … — the first one not in `taken`. */
export function firstFreeSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  if (!used.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`
    if (!used.has(candidate)) return candidate
  }
}

/**
 * Slug for a new or renamed row: an explicit slug is used as-is (the caller checks SLUG_TAKEN);
 * otherwise derived from the name with -2, -3 … on clashes. `fallback` covers names with no Latin letters.
 */
export async function deriveSlug(name: string, fallback: string, findTaken: (prefix: string) => Promise<string[]>): Promise<string> {
  const base = slugify(name) || fallback
  return firstFreeSlug(base, await findTaken(base))
}
