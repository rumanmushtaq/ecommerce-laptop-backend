import type { PrismaService } from '../src/prisma/prisma.service'

/** Empties the phase 5 tables. Run after resetDb/resetCatalog (DiscountCode cascades into orders). */
export async function resetMoney(db: PrismaService): Promise<void> {
  await db.$executeRawUnsafe('TRUNCATE TABLE "Expense", "RecurringExpense", "ExpenseCategory", "DiscountCode", "SiteContent" RESTART IDENTITY CASCADE')
}

/**
 * Pretends the clock says `iso` for the code under test (only Date is faked; timers, promises and I/O run for real,
 * so Nest, Prisma and supertest keep working). Pick a moment in the past: sign-in tokens were issued at real time.
 */
export function freezeTime(iso: string): void {
  jest.useFakeTimers({
    now: new Date(iso),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  })
}

export function unfreezeTime(): void {
  jest.useRealTimers()
}

export async function makeCategory(db: PrismaService, name: string, color = '#ff7a1a') {
  return db.expenseCategory.create({ data: { name, color } })
}

export async function makeExpense(
  db: PrismaService,
  data: { categoryId: string; title?: string; amount: number; date: string; paymentMethod?: 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'JAZZCASH' | 'EASYPAISA' | 'OTHER'; vendor?: string; note?: string },
) {
  return db.expense.create({
    data: {
      categoryId: data.categoryId,
      title: data.title ?? 'Expense',
      amount: data.amount,
      date: new Date(`${data.date}T00:00:00Z`),
      paymentMethod: data.paymentMethod ?? 'CASH',
      vendor: data.vendor ?? null,
      note: data.note ?? null,
    },
  })
}
