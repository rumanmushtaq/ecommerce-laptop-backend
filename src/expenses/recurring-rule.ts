import { addMonths, daysInMonth } from '../common/karachi'

/**
 * The recurring-expense run rule (docs/money-content-contract.md), as pure functions of Karachi dates so the
 * "Run now" button, the daily cron and the DTO's nextRunOn all agree.
 */
export interface RecurringState {
  active: boolean
  dayOfMonth: number
  /** "YYYY-MM-DD" or null when it never ran */
  lastRunOn: string | null
}

/** The day the expense falls due in `month`: dayOfMonth, or the month's last day when the month is shorter. */
export function dueDateIn(month: string, dayOfMonth: number): string {
  const day = Math.min(dayOfMonth, daysInMonth(month))
  return `${month}-${String(day).padStart(2, '0')}`
}

const monthOf = (date: string) => date.slice(0, 7)

/** True when it already ran on or after the 1st of `today`'s month. */
export function ranThisMonth(lastRunOn: string | null, today: string): boolean {
  return lastRunOn !== null && lastRunOn >= `${monthOf(today)}-01`
}

/** Should a run on `today` add this month's expense? */
export function isDue(row: RecurringState, today: string): boolean {
  if (!row.active) return false
  return today >= dueDateIn(monthOf(today), row.dayOfMonth) && !ranThisMonth(row.lastRunOn, today)
}

/**
 * lastRunOn for a row created on `today`: a row created on or after this month's due date is not back-filled
 * (it counts as already run this month); otherwise null so this month's run picks it up.
 */
export function initialLastRunOn(dayOfMonth: number, today: string): string | null {
  return today >= dueDateIn(monthOf(today), dayOfMonth) ? today : null
}

/** When the expense will next be added: null when paused, today when a run is pending, else the next due date. */
export function nextRunOn(row: RecurringState, today: string): string | null {
  if (!row.active) return null
  const month = monthOf(today)
  if (ranThisMonth(row.lastRunOn, today)) return dueDateIn(addMonths(month, 1), row.dayOfMonth)
  const due = dueDateIn(month, row.dayOfMonth)
  return today >= due ? today : due
}
