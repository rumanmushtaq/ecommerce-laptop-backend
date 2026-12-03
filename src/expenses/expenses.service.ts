import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { PAYMENT_METHOD_LABELS } from '../shared'
import type { ExpenseDto, ExpensePage, SessionUser, expenseListQuerySchema, expenseSchema } from '../shared'
import { missingRef, notFound } from '../catalog/errors'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { toCsv, rupees } from '../common/csv'
import { addDays, dateColumn, fromDateColumn, karachiDate } from '../common/karachi'
import { parseSort, skipTake } from '../common/list'
import { PrismaService } from '../prisma/prisma.service'

type ExpenseData = z.output<typeof expenseSchema>
export type ExpenseListQuery = z.output<typeof expenseListQuerySchema>

export const expenseInclude = {
  category: { select: { id: true, name: true, color: true } },
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.ExpenseInclude
type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>

export function toExpenseDto(r: ExpenseRow): ExpenseDto {
  return {
    id: r.id,
    title: r.title,
    amount: r.amount,
    date: fromDateColumn(r.date),
    paymentMethod: r.paymentMethod,
    vendor: r.vendor,
    note: r.note,
    receipt: r.receiptUrl ? { url: r.receiptUrl, publicId: r.receiptPublicId } : null,
    category: r.category,
    recurringId: r.recurringId,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }
}

const EXPENSE_SORTS = ['date', 'amount', 'title', 'createdAt'] as const
/** Export is capped so one click can never pull an unbounded table into memory. */
export const EXPORT_LIMIT = 50_000

export const EXPENSE_CSV_HEADER = ['Date', 'Title', 'Category', 'Amount (Rs)', 'Payment method', 'Vendor', 'Note', 'Receipt']

function receiptColumns(receipt: ExpenseData['receipt']): { receiptUrl?: string | null; receiptPublicId?: string | null } {
  if (receipt === undefined) return {}
  if (receipt === null) return { receiptUrl: null, receiptPublicId: null }
  return { receiptUrl: receipt.url, receiptPublicId: receipt.publicId ?? null }
}

/** Expenses (expenses.view; writes expenses.edit). Dates are Karachi calendar days. */
@Injectable()
export class ExpensesService {
  constructor(private readonly db: PrismaService) {}

  private where(query: ExpenseListQuery): Prisma.ExpenseWhereInput {
    const and: Prisma.ExpenseWhereInput[] = []
    if (query.q) {
      const contains = { contains: query.q, mode: 'insensitive' as const }
      and.push({ OR: [{ title: contains }, { vendor: contains }, { note: contains }] })
    }
    if (query.from) and.push({ date: { gte: dateColumn(query.from) } })
    if (query.to) and.push({ date: { lte: dateColumn(query.to) } })
    if (query.categoryId) and.push({ categoryId: query.categoryId })
    if (query.paymentMethod) and.push({ paymentMethod: query.paymentMethod })
    return { AND: and }
  }

  private orderBy(query: ExpenseListQuery): Prisma.ExpenseOrderByWithRelationInput[] {
    const sort = parseSort(query.sort, EXPENSE_SORTS, { field: 'date', dir: 'desc' })
    // Ties (same day) newest-entered first, then id, so pages never shuffle
    return [{ [sort.field]: sort.dir }, { createdAt: sort.dir }, { id: sort.dir }]
  }

  async list(query: ExpenseListQuery): Promise<ExpensePage> {
    const where = this.where(query)
    const [total, rows, sum] = await Promise.all([
      this.db.expense.count({ where }),
      this.db.expense.findMany({ where, orderBy: this.orderBy(query), ...skipTake(query), include: expenseInclude }),
      this.db.expense.aggregate({ where, _sum: { amount: true } }),
    ])
    return { items: rows.map(toExpenseDto), total, page: query.page, pageSize: query.pageSize, totalAmount: sum._sum.amount ?? 0 }
  }

  /** Every matching row (no paging) as CSV text. */
  async exportCsv(query: ExpenseListQuery): Promise<string> {
    const rows = await this.db.expense.findMany({ where: this.where(query), orderBy: this.orderBy(query), take: EXPORT_LIMIT, include: expenseInclude })
    return toCsv(
      EXPENSE_CSV_HEADER,
      rows.map((r) => [
        fromDateColumn(r.date),
        r.title,
        r.category.name,
        rupees(r.amount),
        PAYMENT_METHOD_LABELS[r.paymentMethod],
        r.vendor,
        r.note,
        r.receiptUrl,
      ]),
    )
  }

  async get(id: string): Promise<ExpenseDto> {
    const row = await this.db.expense.findUnique({ where: { id }, include: expenseInclude })
    if (!row) throw notFound('Expense')
    return toExpenseDto(row)
  }

  /** Category must exist; the date may be at most tomorrow (Karachi) so a late-evening entry is never refused. */
  private async check(input: ExpenseData): Promise<void> {
    if (input.date > addDays(karachiDate(), 1)) {
      throw new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', { date: "Can't be in the future" })
    }
    const category = await this.db.expenseCategory.findUnique({ where: { id: input.categoryId }, select: { id: true } })
    if (!category) throw missingRef('categoryId', 'Choose a category')
  }

  async create(input: ExpenseData, actor: SessionUser): Promise<ExpenseDto> {
    await this.check(input)
    return this.db.$transaction(async (tx) => {
      const row = await tx.expense.create({
        data: {
          categoryId: input.categoryId,
          title: input.title,
          amount: input.amount,
          date: dateColumn(input.date),
          paymentMethod: input.paymentMethod,
          vendor: input.vendor ?? null,
          note: input.note ?? null,
          ...receiptColumns(input.receipt ?? null),
          createdById: actor.id,
        },
        include: expenseInclude,
      })
      await audit(tx, actor, 'expense.create', 'Expense', row.id, { title: row.title, amount: row.amount, date: input.date, categoryId: row.categoryId })
      return toExpenseDto(row)
    })
  }

  /** Full replace; `receipt: null` removes the photo, an omitted receipt keeps it. */
  async update(id: string, input: ExpenseData, actor: SessionUser): Promise<ExpenseDto> {
    const current = await this.db.expense.findUnique({ where: { id }, select: { id: true } })
    if (!current) throw notFound('Expense')
    await this.check(input)
    return this.db.$transaction(async (tx) => {
      const row = await tx.expense.update({
        where: { id },
        data: {
          categoryId: input.categoryId,
          title: input.title,
          amount: input.amount,
          date: dateColumn(input.date),
          paymentMethod: input.paymentMethod,
          vendor: input.vendor ?? null,
          note: input.note ?? null,
          ...receiptColumns(input.receipt),
        },
        include: expenseInclude,
      })
      await audit(tx, actor, 'expense.update', 'Expense', id, {
        title: row.title,
        amount: row.amount,
        date: input.date,
        categoryId: row.categoryId,
        paymentMethod: row.paymentMethod,
        receipt: input.receipt === undefined ? 'kept' : input.receipt === null ? 'removed' : 'set',
      })
      return toExpenseDto(row)
    })
  }

  /** Hard delete; the audit row keeps what it was. */
  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.expense.findUnique({ where: { id }, select: { title: true, amount: true, date: true, categoryId: true } })
    if (!current) throw notFound('Expense')
    await this.db.$transaction(async (tx) => {
      await tx.expense.delete({ where: { id } })
      await audit(tx, actor, 'expense.delete', 'Expense', id, {
        title: current.title,
        amount: current.amount,
        date: fromDateColumn(current.date),
        categoryId: current.categoryId,
      })
    })
  }
}
