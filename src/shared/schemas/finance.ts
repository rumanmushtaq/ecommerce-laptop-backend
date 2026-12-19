import { z } from 'zod'
import { imageRefSchema, listQuerySchema, optionalText, paisaField } from './common'

// ---------- Shared bits ----------

export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'CARD', 'JAZZCASH', 'EASYPAISA', 'OTHER'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  JAZZCASH: 'JazzCash',
  EASYPAISA: 'Easypaisa',
  OTHER: 'Other',
}

/** Calendar day as the business sees it (Asia/Karachi), "2026-12-03". */
export const dateOnlyField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-03')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date')

/** "2026-12" */
export const monthField = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12')

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #ff7a1a')

// ---------- Expense categories ----------

const expenseCategoryName = z.string().trim().min(2, 'At least 2 characters').max(60, 'At most 60 characters')
export const expenseCategorySchema = z.object({
  name: expenseCategoryName,
  color: hexColor.default('#ff7a1a'),
})
export type ExpenseCategoryInput = z.input<typeof expenseCategorySchema>
/** Only the fields sent change (no defaults here, so a rename never resets the colour). */
export const expenseCategoryUpdateSchema = z.object({ name: expenseCategoryName, color: hexColor }).partial()

export interface ExpenseCategoryDto {
  id: string
  name: string
  color: string
  expenseCount: number
  recurringCount: number
}

// ---------- Expenses ----------

export const expenseSchema = z.object({
  categoryId: z.string().min(1, 'Choose a category').max(40),
  title: z.string().trim().min(2, 'At least 2 characters').max(120, 'At most 120 characters'),
  amount: paisaField.min(1, 'Enter an amount'),
  date: dateOnlyField,
  paymentMethod: z.enum(PAYMENT_METHODS, 'Choose how it was paid'),
  vendor: optionalText(120),
  note: optionalText(1000),
  /** Receipt photo; null removes it on update */
  receipt: imageRefSchema.nullable().optional(),
})
export type ExpenseInput = z.input<typeof expenseSchema>

export const expenseListQuerySchema = listQuerySchema.extend({
  /** q matches title, vendor, note. sort: date, amount, title, createdAt (default date:desc) */
  from: dateOnlyField.optional(),
  to: dateOnlyField.optional(),
  categoryId: z.string().max(40).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
})
export type ExpenseListQuery = z.input<typeof expenseListQuerySchema>

export interface ExpenseDto {
  id: string
  title: string
  amount: number
  date: string
  paymentMethod: PaymentMethod
  vendor: string | null
  note: string | null
  receipt: { url: string; publicId: string | null } | null
  category: { id: string; name: string; color: string }
  recurringId: string | null
  createdBy: { id: string; name: string } | null
  createdAt: string
  updatedAt: string
}

/** GET /expenses answers a page plus the sum of every matching row (not only this page). */
export interface ExpensePage {
  items: ExpenseDto[]
  total: number
  page: number
  pageSize: number
  totalAmount: number
}

// ---------- Recurring expenses ----------

const recurringExpenseFields = {
  categoryId: z.string().min(1, 'Choose a category').max(40),
  title: z.string().trim().min(2, 'At least 2 characters').max(120, 'At most 120 characters'),
  amount: paisaField.min(1, 'Enter an amount'),
  /** 29–31 fall back to the month's last day in short months */
  dayOfMonth: z.number().int().min(1, '1 to 31').max(31, '1 to 31'),
  paymentMethod: z.enum(PAYMENT_METHODS, 'Choose how it is paid'),
  active: z.boolean(),
}
export const recurringExpenseSchema = z.object({ ...recurringExpenseFields, active: recurringExpenseFields.active.default(true) })
export type RecurringExpenseInput = z.input<typeof recurringExpenseSchema>
/** Only the fields sent change (no defaults here, so editing the title never re-activates a paused row). */
export const recurringExpenseUpdateSchema = z.object(recurringExpenseFields).partial()

export interface RecurringExpenseDto {
  id: string
  title: string
  amount: number
  dayOfMonth: number
  paymentMethod: PaymentMethod
  active: boolean
  category: { id: string; name: string; color: string }
  /** The month this rule last counted as done. A rule made after its day counts as done without adding anything. */
  lastRunOn: string | null
  /** Date of the last expense this rule actually added (null when it never added one) */
  lastAddedOn: string | null
  /** Next date the expense will be added (null when inactive) */
  nextRunOn: string | null
  createdAt: string
}

export interface RecurringRunResult {
  created: { recurringId: string; expenseId: string; title: string; amount: number; date: string }[]
}

// ---------- Discount codes ----------

export const DISCOUNT_TYPES = ['PERCENT', 'FIXED'] as const
export type DiscountType = (typeof DISCOUNT_TYPES)[number]

export const discountCodeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .min(3, 'At least 3 characters')
      .max(30, 'At most 30 characters')
      .regex(/^[A-Z0-9_-]+$/, 'Letters, numbers, - and _ only'),
    type: z.enum(DISCOUNT_TYPES, 'Choose percent or fixed'),
    /** PERCENT: 1–100. FIXED: paisa. */
    value: z.number().int('Whole numbers only').min(1, 'Must be more than 0'),
    minSubtotal: paisaField.default(0),
    maxUses: z.number().int().min(1, 'At least 1').max(1_000_000).nullable().default(null),
    startsAt: z.iso.datetime({ offset: true, error: 'Pick a start date' }).nullable().default(null),
    endsAt: z.iso.datetime({ offset: true, error: 'Pick an end date' }).nullable().default(null),
    active: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'PERCENT' && v.value > 100) ctx.addIssue({ code: 'custom', path: ['value'], message: 'At most 100%' })
    if (v.type === 'FIXED' && v.value > 100_000_000_00) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Too large' })
    if (v.startsAt && v.endsAt && Date.parse(v.endsAt) <= Date.parse(v.startsAt))
      ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'Must be after the start' })
  })
export type DiscountCodeInput = z.input<typeof discountCodeSchema>

export const DISCOUNT_STATES = ['active', 'scheduled', 'expired', 'used_up', 'inactive'] as const
export type DiscountState = (typeof DISCOUNT_STATES)[number]

export const discountListQuerySchema = listQuerySchema.extend({
  /** sort: code, createdAt, usedCount, endsAt (default createdAt:desc) */
  state: z.enum(DISCOUNT_STATES).optional(),
})

export interface DiscountCodeDto {
  id: string
  code: string
  type: DiscountType
  value: number
  minSubtotal: number
  maxUses: number | null
  usedCount: number
  startsAt: string | null
  endsAt: string | null
  active: boolean
  /** Worked out from active, dates and uses at request time */
  state: DiscountState
  /** Sum of discounts given on non-cancelled orders */
  totalDiscounted: number
  orderCount: number
  createdAt: string
}

/** Same words the checkout promo box uses, e.g. "10% off" or "Rs 5,000 off orders of Rs 50,000 or more" */
export function describeDiscount(d: { type: DiscountType; value: number; minSubtotal: number }): string {
  const rs = (paisa: number) => `Rs ${Math.round(paisa / 100).toLocaleString('en-US')}`
  const off = d.type === 'PERCENT' ? `${d.value}% off` : `${rs(d.value)} off`
  return d.minSubtotal > 0 ? `${off} orders of ${rs(d.minSubtotal)} or more` : off
}

// ---------- Dashboard ----------

export const DASHBOARD_RANGES = [7, 30, 90] as const
export const dashboardQuerySchema = z.object({
  days: z.coerce
    .number()
    .refine((n) => (DASHBOARD_RANGES as readonly number[]).includes(n), 'Use 7, 30 or 90')
    .default(30),
})

export interface DashboardStats {
  rangeDays: number
  /** Non-cancelled orders placed in the range (order totals) */
  revenue: number
  /** Same window just before, for the % change chip */
  previousRevenue: number
  orderCount: number
  previousOrderCount: number
  averageOrderValue: number
  ordersToday: number
  revenueToday: number
  /** PENDING + CONFIRMED + PACKED: orders the team still has to ship */
  toShip: number
  openReturns: number
  /** One row per day in the range (Asia/Karachi days), oldest first, zero-filled */
  salesByDay: { date: string; revenue: number; orders: number }[]
  topProducts: { productId: string; name: string; image: string | null; units: number; revenue: number }[]
  lowStock: { variantId: string; productId: string; productName: string; variantName: string; sku: string; stock: number; lowStockAt: number }[]
  recentOrders: { id: string; number: string; customerName: string; total: number; status: string; createdAt: string }[]
  /** costs.view only (otherwise omitted) */
  grossProfit?: number
  /** expenses.view only (otherwise omitted): expenses dated in the range */
  expenses?: number
}

// ---------- Profit & loss ----------

export const profitQuerySchema = z.object({
  /** Report covers 12 months ending with this one (default: current month) */
  to: monthField.optional(),
  months: z.coerce.number().int().min(1).max(24).default(12),
})

export interface ProfitMonth {
  month: string
  /** Totals of orders whose DELIVERED event falls in the month (incl. shipping fees) */
  revenue: number
  shippingIncome: number
  discounts: number
  /** unitCost × quantity of those orders, minus cost of returned items put back on the shelf that month */
  costOfGoods: number
  /** Return refunds resolved in the month */
  refunds: number
  /** revenue − refunds − costOfGoods */
  grossProfit: number
  expenses: number
  /** grossProfit − expenses */
  netProfit: number
  deliveredOrders: number
}

export interface ProfitReport {
  months: ProfitMonth[]
  totals: Omit<ProfitMonth, 'month'>
  /** Expenses per category over the whole period, biggest first */
  expensesByCategory: { categoryId: string; name: string; color: string; amount: number }[]
}
