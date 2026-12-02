import type { Page } from '../shared'

/** `?sort=field:dir` checked against a whitelist; anything else falls back to the default. */
export function parseSort<F extends string>(
  sort: string | undefined,
  allowed: readonly F[],
  fallback: { field: F; dir: 'asc' | 'desc' },
): { field: F; dir: 'asc' | 'desc' } {
  if (!sort) return fallback
  const [field, dir] = sort.split(':') as [string, string]
  if (!(allowed as readonly string[]).includes(field) || (dir !== 'asc' && dir !== 'desc')) return fallback
  return { field: field as F, dir }
}

/** Escapes % _ and \ for a SQL LIKE / ILIKE pattern. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`)
}

export function pageOf<T>(items: T[], total: number, query: { page: number; pageSize: number }): Page<T> {
  return { items, total, page: query.page, pageSize: query.pageSize }
}

export function skipTake(query: { page: number; pageSize: number }): { skip: number; take: number } {
  return { skip: (query.page - 1) * query.pageSize, take: query.pageSize }
}
