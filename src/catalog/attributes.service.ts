import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { AttributeDto, SessionUser, attributeSchema, attributeUpdateSchema } from '../shared'
import { ApiException } from '../common/api-exception'
import { audit, changes } from '../common/audit'
import { isUniqueViolation } from '../common/prisma-errors'
import { PrismaService } from '../prisma/prisma.service'
import { toAttributeDto } from './catalog.mappers'
import { missingRef, notFound } from './errors'

type AttributeData = z.output<typeof attributeSchema>
type AttributePatch = z.output<typeof attributeUpdateSchema>

const keyTaken = () =>
  new ApiException(409, 'KEY_TAKEN', 'This category already has an attribute with that key', { key: 'Already used in this category' })

const withUsage = { _count: { select: { values: true } } } as const

/** Trimmed, de-duplicated (case-insensitively, first spelling wins), order kept. */
function cleanOptions(options: string[]): string[] {
  const seen = new Set<string>()
  return options.filter((o) => {
    const k = o.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

@Injectable()
export class AttributesService {
  constructor(private readonly db: PrismaService) {}

  async list(categoryId: string): Promise<{ items: AttributeDto[] }> {
    const category = await this.db.category.findUnique({ where: { id: categoryId }, select: { id: true } })
    if (!category) throw notFound('Category')
    const rows = await this.db.attribute.findMany({
      where: { categoryId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: withUsage,
    })
    return { items: rows.map(toAttributeDto) }
  }

  async create(input: AttributeData, actor: SessionUser): Promise<AttributeDto> {
    const category = await this.db.category.findUnique({ where: { id: input.categoryId }, select: { id: true } })
    if (!category) throw missingRef('categoryId', 'Category not found')
    const taken = await this.db.attribute.findUnique({ where: { categoryId_key: { categoryId: input.categoryId, key: input.key } } })
    if (taken) throw keyTaken()
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.attribute.create({
          data: {
            categoryId: input.categoryId,
            name: input.name,
            key: input.key,
            type: input.type,
            unit: input.unit ?? null,
            // Options only mean something for SELECT
            options: input.type === 'SELECT' ? cleanOptions(input.options) : [],
            filterable: input.filterable,
            sortOrder: input.sortOrder,
          },
          include: withUsage,
        })
        await audit(tx, actor, 'attribute.create', 'Attribute', row.id, { categoryId: row.categoryId, key: row.key, type: row.type })
        return toAttributeDto(row)
      })
    } catch (e) {
      if (isUniqueViolation(e)) throw keyTaken()
      throw e
    }
  }

  async update(id: string, input: AttributePatch, actor: SessionUser): Promise<AttributeDto> {
    const current = await this.db.attribute.findUnique({ where: { id } })
    if (!current) throw notFound('Attribute')
    const data: Prisma.AttributeUpdateInput = {}
    if (input.name !== undefined) data.name = input.name
    if ('unit' in input) data.unit = input.unit ?? null
    if (input.filterable !== undefined) data.filterable = input.filterable
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder

    return this.db.$transaction(async (tx) => {
      if (input.options !== undefined && current.type === 'SELECT') {
        const options = cleanOptions(input.options)
        if (options.length === 0) {
          throw new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', { options: 'Add at least one option' })
        }
        const removed = current.options.filter((o) => !options.includes(o))
        if (removed.length > 0) {
          const used = await tx.productAttributeValue.groupBy({
            by: ['value'],
            where: { attributeId: id, value: { in: removed } },
            _count: { _all: true },
          })
          if (used.length > 0) {
            const list = used.map((u) => `"${u.value}" (${u._count._all})`).join(', ')
            const message = `Still used by products: ${list}. Change those products first`
            throw new ApiException(409, 'OPTION_IN_USE', message, { options: message })
          }
        }
        data.options = options
      }
      const row = await tx.attribute.update({ where: { id }, data, include: withUsage })
      await audit(tx, actor, 'attribute.update', 'Attribute', id, changes(input))
      return toAttributeDto(row)
    })
  }

  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.attribute.findUnique({ where: { id }, include: withUsage })
    if (!current) throw notFound('Attribute')
    await this.db.$transaction(async (tx) => {
      // Its product values go with it (onDelete: Cascade)
      await tx.attribute.delete({ where: { id } })
      await audit(tx, actor, 'attribute.delete', 'Attribute', id, {
        categoryId: current.categoryId,
        key: current.key,
        removedValues: current._count.values,
      })
    })
  }
}
