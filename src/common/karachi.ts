/**
 * Business dates are Asia/Karachi: UTC+5 all year (Pakistan has no daylight saving). Calendar days are plain
 * "YYYY-MM-DD" strings and months "YYYY-MM"; the helpers below do all the day/month maths on those strings so
 * no code depends on the server's own time zone.
 */
export const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** Karachi calendar day of an instant, e.g. 2026-12-02T19:30Z → "2026-12-03". */
export function karachiDate(at: Date = new Date()): string {
  return new Date(at.getTime() + KARACHI_OFFSET_MS).toISOString().slice(0, 10)
}

/** Karachi month of an instant, "2026-12". */
export function karachiMonth(at: Date = new Date()): string {
  return karachiDate(at).slice(0, 7)
}

/** The instant a Karachi day starts (its midnight), optionally `addDays` later. */
export function karachiDayStart(date: string, addDays = 0): Date {
  return new Date(Date.parse(`${date}T00:00:00Z`) - KARACHI_OFFSET_MS + addDays * DAY_MS)
}

/** The instant a Karachi month starts. */
export function karachiMonthStart(month: string): Date {
  return karachiDayStart(`${month}-01`)
}

/** "2026-12-31" + 1 → "2027-01-01" */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/** "2026-12" + 1 → "2027-01"; negative counts go back. */
export function addMonths(month: string, months: number): string {
  const [y, m] = month.split('-').map(Number)
  const index = y * 12 + (m - 1) + months
  const year = Math.floor(index / 12)
  return `${String(year).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`
}

/** 28–31 */
export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** `count` consecutive days ending with `last`, oldest first. */
export function daysEnding(last: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(last, i - count + 1))
}

/** `count` consecutive months ending with `last`, oldest first. */
export function monthsEnding(last: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addMonths(last, i - count + 1))
}

/** A day as Prisma wants it for a `@db.Date` column (UTC midnight of that calendar day). */
export function dateColumn(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}

/** A `@db.Date` value back to "YYYY-MM-DD". */
export function fromDateColumn(value: Date): string {
  return value.toISOString().slice(0, 10)
}
