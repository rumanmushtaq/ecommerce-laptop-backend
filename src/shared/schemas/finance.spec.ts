import { discountCodeSchema, expenseCategoryUpdateSchema, expenseSchema, recurringExpenseSchema, recurringExpenseUpdateSchema } from './finance'
import { CONTENT_DEFAULTS, readContent } from './content'

describe('finance schemas', () => {
  it('update schemas change only the fields sent (no defaults sneak in)', () => {
    expect(expenseCategoryUpdateSchema.parse({ name: 'Rent' })).toEqual({ name: 'Rent' })
    expect(recurringExpenseUpdateSchema.parse({ title: 'Shop rent' })).toEqual({ title: 'Shop rent' })
    expect(recurringExpenseUpdateSchema.parse({})).toEqual({})
  })

  it('create schemas still apply their defaults', () => {
    expect(recurringExpenseSchema.parse({ categoryId: 'c', title: 'Rent', amount: 100, dayOfMonth: 1, paymentMethod: 'CASH' }).active).toBe(true)
  })

  it('rejects impossible dates and day 0 / 32', () => {
    const e = { categoryId: 'c', title: 'Rent', amount: 100, paymentMethod: 'CASH' }
    expect(expenseSchema.safeParse({ ...e, date: '2026-02-30' }).success).toBe(false)
    expect(expenseSchema.safeParse({ ...e, date: '2028-02-29' }).success).toBe(true)
    const r = { categoryId: 'c', title: 'Rent', amount: 100, paymentMethod: 'CASH' }
    expect(recurringExpenseSchema.safeParse({ ...r, dayOfMonth: 0 }).success).toBe(false)
    expect(recurringExpenseSchema.safeParse({ ...r, dayOfMonth: 32 }).success).toBe(false)
  })

  it('upper-cases discount codes and checks percent and dates', () => {
    expect(discountCodeSchema.parse({ code: ' night10 ', type: 'PERCENT', value: 10 }).code).toBe('NIGHT10')
    expect(discountCodeSchema.safeParse({ code: 'X10', type: 'PERCENT', value: 101 }).success).toBe(false)
    const backwards = discountCodeSchema.safeParse({ code: 'X10', type: 'FIXED', value: 1, startsAt: '2026-12-10T00:00:00Z', endsAt: '2026-12-01T00:00:00Z' })
    expect(backwards.error?.issues[0].path).toEqual(['endsAt'])
  })
})

describe('readContent', () => {
  it('falls back to the default for a missing or broken row', () => {
    expect(readContent('shipping', undefined)).toEqual(CONTENT_DEFAULTS.shipping)
    expect(readContent('shipping', { flatFee: -1, freeOver: 0 })).toEqual(CONTENT_DEFAULTS.shipping)
    expect(readContent('hero', { eyebrow: 'old shape' })).toEqual(CONTENT_DEFAULTS.hero)
    expect(readContent('shipping', { flatFee: 0, freeOver: 0 })).toEqual({ flatFee: 0, freeOver: 0 })
  })
})
