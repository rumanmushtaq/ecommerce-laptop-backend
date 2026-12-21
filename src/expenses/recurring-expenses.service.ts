import { Injectable, Logger } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { RecurringExpenseDto, RecurringRunResult, SessionUser, recurringExpenseSchema, recurringExpenseUpdateSchema } from '../shared'
import { missingRef, notFound } from '../catalog/errors'
import { audit, changes } from '../common/audit'
import { dateColumn, fromDateColumn, karachiDate } from '../common/karachi'
import { PrismaService } from '../prisma/prisma.service'
import { dueDateIn, initialLastRunOn, isDue, nextRunOn } from './recurring-rule'

type RecurringData = z.output<typeof recurringExpenseSchema>
type RecurringPatch = z.output<typeof recurringExpenseUpdateSchema>

const recurringInclude = {
  category: { select: { id: true, name: true, color: true } },
  // The newest expense this rule added: "Last added" shows it, not lastRunOn (which a new rule gets without adding anything)
  expenses: { orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 1, select: { date: true } },
} satisfies Prisma.RecurringExpenseInclude
type RecurringRow = Prisma.RecurringExpenseGetPayload<{ include: typeof recurringInclude }>

export const AUTO_NOTE = 'Added automatically'

function toDto(r: RecurringRow, today: string): RecurringExpenseDto {
  const lastRunOn = r.lastRunOn ? fromDateColumn(r.lastRunOn) : null
  return {
    id: r.id,
    title: r.title,
    amount: r.amount,
    dayOfMonth: r.dayOfMonth,
    paymentMethod: r.paymentMethod,
    active: r.active,
    category: r.category,
    lastRunOn,
    lastAddedOn: r.expenses[0] ? fromDateColumn(r.expenses[0].date) : null,
    nextRunOn: nextRunOn({ active: r.active, dayOfMonth: r.dayOfMonth, lastRunOn }, today),
    createdAt: r.createdAt.toISOString(),
  }
}

/** Monthly expenses (rent, salaries …) that add themselves on their day; see recurring-rule.ts for the rule. */
@Injectable()
export class RecurringExpensesService {
  private readonly logger = new Logger('RecurringExpenses')

  constructor(private readonly db: PrismaService) {}

  async list(): Promise<{ items: RecurringExpenseDto[] }> {
    const today = karachiDate()
    const rows = await this.db.recurringExpense.findMany({ include: recurringInclude, orderBy: [{ dayOfMonth: 'asc' }, { title: 'asc' }, { id: 'asc' }] })
    return { items: rows.map((r) => toDto(r, today)) }
  }

  private async assertCategory(categoryId: string): Promise<void> {
    const found = await this.db.expenseCategory.findUnique({ where: { id: categoryId }, select: { id: true } })
    if (!found) throw missingRef('categoryId', 'Choose a category')
  }

  async create(input: RecurringData, actor: SessionUser): Promise<RecurringExpenseDto> {
    await this.assertCategory(input.categoryId)
    const today = karachiDate()
    // Made on or after this month's due date → no back-fill for this month
    const lastRunOn = initialLastRunOn(input.dayOfMonth, today)
    return this.db.$transaction(async (tx) => {
      const row = await tx.recurringExpense.create({
        data: { ...input, lastRunOn: lastRunOn ? dateColumn(lastRunOn) : null },
        include: recurringInclude,
      })
      await audit(tx, actor, 'recurringExpense.create', 'RecurringExpense', row.id, { ...input, lastRunOn })
      return toDto(row, today)
    })
  }

  async update(id: string, input: RecurringPatch, actor: SessionUser): Promise<RecurringExpenseDto> {
    const current = await this.db.recurringExpense.findUnique({ where: { id }, select: { id: true } })
    if (!current) throw notFound('Recurring expense')
    if (input.categoryId !== undefined) await this.assertCategory(input.categoryId)
    return this.db.$transaction(async (tx) => {
      const row = await tx.recurringExpense.update({ where: { id }, data: input, include: recurringInclude })
      await audit(tx, actor, 'recurringExpense.update', 'RecurringExpense', id, changes(input))
      return toDto(row, karachiDate())
    })
  }

  /** Expenses it already added stay (their recurringId becomes null). */
  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.recurringExpense.findUnique({ where: { id }, select: { title: true, amount: true, dayOfMonth: true } })
    if (!current) throw notFound('Recurring expense')
    await this.db.$transaction(async (tx) => {
      await tx.recurringExpense.delete({ where: { id } })
      await audit(tx, actor, 'recurringExpense.delete', 'RecurringExpense', id, current)
    })
  }

  /**
   * Adds this month's expense for every active row that is due and has not run this month. Each row is its own
   * transaction, claimed first with a guarded update of lastRunOn: a second run at the same moment (button + cron,
   * two servers) waits on the row lock, then matches nothing, so an expense is never added twice.
   * `actor` is the user who pressed "Run now", or null for the cron.
   */
  async run(actor: SessionUser | null, now = new Date()): Promise<RecurringRunResult> {
    const today = karachiDate(now)
    const month = today.slice(0, 7)
    const monthStart = dateColumn(`${month}-01`)
    const candidates = await this.db.recurringExpense.findMany({
      where: { active: true, OR: [{ lastRunOn: null }, { lastRunOn: { lt: monthStart } }] },
      orderBy: { id: 'asc' },
    })
    const created: RecurringRunResult['created'] = []
    for (const r of candidates) {
      if (!isDue({ active: r.active, dayOfMonth: r.dayOfMonth, lastRunOn: r.lastRunOn ? fromDateColumn(r.lastRunOn) : null }, today)) continue
      const due = dueDateIn(month, r.dayOfMonth)
      const made = await this.db.$transaction(async (tx) => {
        const claimed = await tx.recurringExpense.updateMany({
          where: { id: r.id, active: true, OR: [{ lastRunOn: null }, { lastRunOn: { lt: monthStart } }] },
          data: { lastRunOn: dateColumn(today) },
        })
        if (claimed.count !== 1) return null
        // Re-read under the lock: an edit made since the list above (amount, title …) is what gets added
        const fresh = await tx.recurringExpense.findUniqueOrThrow({ where: { id: r.id } })
        const expense = await tx.expense.create({
          data: {
            categoryId: fresh.categoryId,
            title: fresh.title,
            amount: fresh.amount,
            date: dateColumn(due),
            paymentMethod: fresh.paymentMethod,
            note: AUTO_NOTE,
            recurringId: fresh.id,
            createdById: null,
          },
          select: { id: true, title: true, amount: true },
        })
        await tx.auditLog.create({
          data: {
            userId: actor?.id ?? null,
            action: 'expense.create',
            entity: 'Expense',
            entityId: expense.id,
            data: { title: expense.title, amount: expense.amount, date: due, recurringId: fresh.id, source: actor ? 'run' : 'cron' },
          },
        })
        return { recurringId: fresh.id, expenseId: expense.id, title: expense.title, amount: expense.amount, date: due }
      })
      if (made) created.push(made)
    }
    if (created.length > 0) this.logger.log(`Added ${created.length} recurring expense(s) for ${month}`)
    return { created }
  }
}
