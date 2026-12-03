import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { ExpenseCategoryDto, SessionUser, expenseCategorySchema, expenseCategoryUpdateSchema } from '../shared'
import { inUse, nameTaken, notFound } from '../catalog/errors'
import { audit, changes } from '../common/audit'
import { isUniqueViolation } from '../common/prisma-errors'
import { PrismaService } from '../prisma/prisma.service'

type CategoryData = z.output<typeof expenseCategorySchema>
type CategoryPatch = z.output<typeof expenseCategoryUpdateSchema>

const withCounts = { _count: { select: { expenses: true, recurring: true } } } as const
type CategoryRow = Prisma.ExpenseCategoryGetPayload<{ include: typeof withCounts }>

function toDto(r: CategoryRow): ExpenseCategoryDto {
  return { id: r.id, name: r.name, color: r.color, expenseCount: r._count.expenses, recurringCount: r._count.recurring }
}

/** Expense categories (expenses.view; writes expenses.edit). Names are unique ignoring case. */
@Injectable()
export class ExpenseCategoriesService {
  constructor(private readonly db: PrismaService) {}

  async list(): Promise<{ items: ExpenseCategoryDto[] }> {
    const rows = await this.db.expenseCategory.findMany({ include: withCounts })
    rows.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
    return { items: rows.map(toDto) }
  }

  private async assertNameFree(name: string, exceptId?: string): Promise<void> {
    const clash = await this.db.expenseCategory.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } })
    if (clash && clash.id !== exceptId) throw nameTaken()
  }

  async create(input: CategoryData, actor: SessionUser): Promise<ExpenseCategoryDto> {
    await this.assertNameFree(input.name)
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.expenseCategory.create({ data: { name: input.name, color: input.color }, include: withCounts })
        await audit(tx, actor, 'expenseCategory.create', 'ExpenseCategory', row.id, { name: row.name, color: row.color })
        return toDto(row)
      })
    } catch (e) {
      throw isUniqueViolation(e, 'name') ? nameTaken() : e
    }
  }

  async update(id: string, input: CategoryPatch, actor: SessionUser): Promise<ExpenseCategoryDto> {
    const current = await this.db.expenseCategory.findUnique({ where: { id }, select: { name: true } })
    if (!current) throw notFound('Expense category')
    if (input.name !== undefined && input.name !== current.name) await this.assertNameFree(input.name, id)
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.expenseCategory.update({ where: { id }, data: { name: input.name, color: input.color }, include: withCounts })
        await audit(tx, actor, 'expenseCategory.update', 'ExpenseCategory', id, changes(input))
        return toDto(row)
      })
    } catch (e) {
      throw isUniqueViolation(e, 'name') ? nameTaken() : e
    }
  }

  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.expenseCategory.findUnique({ where: { id }, include: withCounts })
    if (!current) throw notFound('Expense category')
    if (current._count.expenses > 0 || current._count.recurring > 0) {
      throw inUse('This category still has expenses or recurring expenses. Move them to another category first')
    }
    try {
      await this.db.$transaction(async (tx) => {
        await tx.expenseCategory.delete({ where: { id } })
        await audit(tx, actor, 'expenseCategory.delete', 'ExpenseCategory', id, { name: current.name })
      })
    } catch (e) {
      // An expense was added to it a moment ago (the foreign key refuses the delete)
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') throw inUse('This category still has expenses')
      throw e
    }
  }
}
