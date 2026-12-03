import { dueDateIn, initialLastRunOn, isDue, nextRunOn, ranThisMonth } from './recurring-rule'

const row = (dayOfMonth: number, lastRunOn: string | null = null, active = true) => ({ active, dayOfMonth, lastRunOn })

describe('dueDateIn', () => {
  it('is the day itself when the month is long enough', () => {
    expect(dueDateIn('2026-12', 1)).toBe('2026-12-01')
    expect(dueDateIn('2026-12', 15)).toBe('2026-12-15')
    expect(dueDateIn('2026-12', 31)).toBe('2026-12-31')
  })

  it('falls back to the last day in short months', () => {
    expect(dueDateIn('2026-02', 31)).toBe('2026-02-28')
    expect(dueDateIn('2026-02', 29)).toBe('2026-02-28')
    expect(dueDateIn('2028-02', 29)).toBe('2028-02-29')
    expect(dueDateIn('2028-02', 31)).toBe('2028-02-29')
    expect(dueDateIn('2026-04', 31)).toBe('2026-04-30')
    expect(dueDateIn('2026-04', 30)).toBe('2026-04-30')
  })
})

describe('isDue', () => {
  it('is due on the due date and after it, not before', () => {
    expect(isDue(row(15), '2026-12-14')).toBe(false)
    expect(isDue(row(15), '2026-12-15')).toBe(true)
    expect(isDue(row(15), '2026-12-31')).toBe(true)
  })

  it('handles day 31 in a 30-day month and in February', () => {
    expect(isDue(row(31), '2026-04-29')).toBe(false)
    expect(isDue(row(31), '2026-04-30')).toBe(true)
    expect(isDue(row(31), '2026-02-27')).toBe(false)
    expect(isDue(row(31), '2026-02-28')).toBe(true)
    expect(isDue(row(30), '2028-02-29')).toBe(true)
    expect(isDue(row(31), '2026-12-30')).toBe(false)
  })

  it('runs once per month: not again after it ran on or after the 1st', () => {
    expect(isDue(row(1, '2026-12-01'), '2026-12-20')).toBe(false)
    expect(isDue(row(1, '2026-12-03'), '2026-12-31')).toBe(false)
    expect(isDue(row(1, '2026-11-30'), '2026-12-01')).toBe(true)
    expect(isDue(row(28, '2026-11-28'), '2026-12-28')).toBe(true)
  })

  it('catches up later in the month when the cron missed the day', () => {
    expect(isDue(row(5, '2026-11-05'), '2026-12-20')).toBe(true)
  })

  it('never fires for a paused row', () => {
    expect(isDue(row(1, null, false), '2026-12-31')).toBe(false)
  })

  it('works across the year end', () => {
    expect(isDue(row(1, '2026-12-01'), '2027-01-01')).toBe(true)
    expect(isDue(row(31, '2026-12-31'), '2027-01-30')).toBe(false)
    expect(isDue(row(31, '2026-12-31'), '2027-01-31')).toBe(true)
  })
})

describe('ranThisMonth', () => {
  it('compares with the 1st of the month', () => {
    expect(ranThisMonth(null, '2026-12-03')).toBe(false)
    expect(ranThisMonth('2026-11-30', '2026-12-03')).toBe(false)
    expect(ranThisMonth('2026-12-01', '2026-12-03')).toBe(true)
  })
})

describe('initialLastRunOn (a new row is not back-filled for this month)', () => {
  it('marks this month as done when created on or after the due date', () => {
    expect(initialLastRunOn(1, '2026-12-03')).toBe('2026-12-03')
    expect(initialLastRunOn(3, '2026-12-03')).toBe('2026-12-03')
    expect(initialLastRunOn(31, '2026-02-28')).toBe('2026-02-28')
  })

  it('leaves it null when the due date is still ahead', () => {
    expect(initialLastRunOn(4, '2026-12-03')).toBeNull()
    expect(initialLastRunOn(31, '2026-12-30')).toBeNull()
  })
})

describe('nextRunOn', () => {
  it('is null for a paused row', () => {
    expect(nextRunOn(row(5, null, false), '2026-12-03')).toBeNull()
  })

  it('is this month’s due date while it is ahead', () => {
    expect(nextRunOn(row(28), '2026-12-03')).toBe('2026-12-28')
    expect(nextRunOn(row(31), '2027-02-10')).toBe('2027-02-28')
  })

  it('is today while a run is pending (due, not yet run)', () => {
    expect(nextRunOn(row(1, '2026-11-01'), '2026-12-03')).toBe('2026-12-03')
  })

  it('is next month’s due date once it ran, with the short-month fallback', () => {
    expect(nextRunOn(row(1, '2026-12-01'), '2026-12-03')).toBe('2027-01-01')
    expect(nextRunOn(row(31, '2027-01-31'), '2027-01-31')).toBe('2027-02-28')
    expect(nextRunOn(row(30, '2028-01-30'), '2028-01-31')).toBe('2028-02-29')
  })

  it('matches the create rule: a row made after its day waits for next month', () => {
    const today = '2026-12-03'
    expect(nextRunOn(row(1, initialLastRunOn(1, today)), today)).toBe('2027-01-01')
    expect(nextRunOn(row(10, initialLastRunOn(10, today)), today)).toBe('2026-12-10')
  })
})
