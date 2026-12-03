import { addDays, addMonths, dateColumn, daysEnding, daysInMonth, fromDateColumn, karachiDate, karachiDayStart, karachiMonth, karachiMonthStart, monthsEnding } from './karachi'

describe('Karachi dates (UTC+5, no DST)', () => {
  it('turns over at Karachi midnight, which is 19:00 UTC the day before', () => {
    expect(karachiDate(new Date('2026-12-02T18:59:59.999Z'))).toBe('2026-12-02')
    expect(karachiDate(new Date('2026-12-02T19:00:00.000Z'))).toBe('2026-12-03')
    expect(karachiDate(new Date('2026-12-03T18:59:59.999Z'))).toBe('2026-12-03')
  })

  it('rolls the month and the year at Karachi midnight', () => {
    expect(karachiMonth(new Date('2026-11-30T18:59:59Z'))).toBe('2026-11')
    expect(karachiMonth(new Date('2026-11-30T19:00:00Z'))).toBe('2026-12')
    expect(karachiDate(new Date('2026-12-31T19:00:00Z'))).toBe('2027-01-01')
  })

  it('gives the instant a Karachi day or month starts', () => {
    expect(karachiDayStart('2026-12-03').toISOString()).toBe('2026-12-02T19:00:00.000Z')
    expect(karachiDayStart('2026-12-03', 1).toISOString()).toBe('2026-12-03T19:00:00.000Z')
    expect(karachiDayStart('2026-03-01', -1).toISOString()).toBe('2026-02-27T19:00:00.000Z')
    expect(karachiMonthStart('2027-01').toISOString()).toBe('2026-12-31T19:00:00.000Z')
  })

  it('adds days across month, year and leap-day boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2026-12-03', 0)).toBe('2026-12-03')
  })

  it('adds months across years, both ways', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2026-01', -1)).toBe('2025-12')
    expect(addMonths('2026-05', -17)).toBe('2024-12')
    expect(addMonths('2026-05', 24)).toBe('2028-05')
  })

  it('knows the length of every month, leap years included', () => {
    expect(daysInMonth('2026-01')).toBe(31)
    expect(daysInMonth('2026-02')).toBe(28)
    expect(daysInMonth('2028-02')).toBe(29)
    expect(daysInMonth('2100-02')).toBe(28)
    expect(daysInMonth('2000-02')).toBe(29)
    expect(daysInMonth('2026-04')).toBe(30)
    expect(daysInMonth('2026-12')).toBe(31)
  })

  it('lists days and months oldest first, ending with the given one', () => {
    expect(daysEnding('2026-03-02', 4)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02'])
    expect(daysEnding('2026-12-03', 1)).toEqual(['2026-12-03'])
    expect(monthsEnding('2027-02', 3)).toEqual(['2026-12', '2027-01', '2027-02'])
    expect(daysEnding('2026-12-03', 90)).toHaveLength(90)
  })

  it('round-trips @db.Date values without shifting the day', () => {
    expect(dateColumn('2026-12-03').toISOString()).toBe('2026-12-03T00:00:00.000Z')
    expect(fromDateColumn(dateColumn('2028-02-29'))).toBe('2028-02-29')
  })
})
