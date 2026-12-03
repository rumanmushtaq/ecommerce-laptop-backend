import { discountState } from './discount-state'

const NOW = new Date('2026-12-03T10:00:00Z')
const base = { active: true, maxUses: null, usedCount: 0, startsAt: null, endsAt: null }
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs)

describe('discountState', () => {
  it('is active with no limits', () => {
    expect(discountState(base, NOW)).toBe('active')
  })

  it('is active inside its window and under its limit', () => {
    expect(discountState({ ...base, startsAt: at(-1000), endsAt: at(1000), maxUses: 5, usedCount: 4 }, NOW)).toBe('active')
  })

  it('is scheduled until startsAt, active from startsAt exactly', () => {
    expect(discountState({ ...base, startsAt: at(1) }, NOW)).toBe('scheduled')
    expect(discountState({ ...base, startsAt: at(0) }, NOW)).toBe('active')
  })

  it('is expired from endsAt exactly (same boundary as the checkout)', () => {
    expect(discountState({ ...base, endsAt: at(0) }, NOW)).toBe('expired')
    expect(discountState({ ...base, endsAt: at(1) }, NOW)).toBe('active')
  })

  it('is used_up once usedCount reaches maxUses', () => {
    expect(discountState({ ...base, maxUses: 3, usedCount: 3 }, NOW)).toBe('used_up')
    expect(discountState({ ...base, maxUses: 3, usedCount: 7 }, NOW)).toBe('used_up')
    expect(discountState({ ...base, maxUses: 3, usedCount: 2 }, NOW)).toBe('active')
  })

  it('follows the order inactive → used_up → expired → scheduled → active', () => {
    const everything = { active: false, maxUses: 1, usedCount: 1, startsAt: at(1000), endsAt: at(-1000) }
    expect(discountState(everything, NOW)).toBe('inactive')
    expect(discountState({ ...everything, active: true }, NOW)).toBe('used_up')
    expect(discountState({ ...everything, active: true, usedCount: 0 }, NOW)).toBe('expired')
    expect(discountState({ ...everything, active: true, usedCount: 0, endsAt: null }, NOW)).toBe('scheduled')
  })

  it('defaults now to the current time', () => {
    expect(discountState({ ...base, endsAt: new Date(Date.now() - 1) })).toBe('expired')
  })
})
