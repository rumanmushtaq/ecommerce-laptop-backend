import { Injectable } from '@nestjs/common'
import type { Prisma, Supplier } from '@prisma/client'
import type { z } from 'zod'
import type { ListQuery, Page, SessionUser, SupplierDto, supplierSchema, supplierUpdateSchema } from '../shared'
import { audit, changes } from '../common/audit'
import { pageOf, parseSort, skipTake } from '../common/list'
import { PrismaService } from '../prisma/prisma.service'
import { inUse, notFound } from '../catalog/errors'

type SupplierData = z.output<typeof supplierSchema>
type SupplierPatch = z.output<typeof supplierUpdateSchema>

const SUPPLIER_SORTS = ['name', 'createdAt'] as const
const withCount = { _count: { select: { purchases: true } } } as const

function toSupplierDto(s: Supplier & { _count: { purchases: number } }): SupplierDto {
  return {
    id: s.id,
    name: s.name,
    contactName: s.contactName,
    phone: s.phone,
    email: s.email,
    address: s.address,
    notes: s.notes,
    purchaseCount: s._count.purchases,
    createdAt: s.createdAt.toISOString(),
  }
}

const TEXT_FIELDS = ['contactName', 'phone', 'email', 'address', 'notes'] as const

@Injectable()
export class SuppliersService {
  constructor(private readonly db: PrismaService) {}

  async list(query: ListQuery): Promise<Page<SupplierDto>> {
    const where: Prisma.SupplierWhereInput = {}
    if (query.q) {
      const contains = { contains: query.q, mode: 'insensitive' as const }
      where.OR = [{ name: contains }, { contactName: contains }, { phone: contains }, { email: contains }]
    }
    const sort = parseSort(query.sort, SUPPLIER_SORTS, { field: 'name', dir: 'asc' })
    const [total, rows] = await Promise.all([
      this.db.supplier.count({ where }),
      this.db.supplier.findMany({ where, orderBy: [{ [sort.field]: sort.dir }, { id: 'asc' }], ...skipTake(query), include: withCount }),
    ])
    return pageOf(rows.map(toSupplierDto), total, query)
  }

  async create(input: SupplierData, actor: SessionUser): Promise<SupplierDto> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.supplier.create({
        data: {
          name: input.name,
          contactName: input.contactName ?? null,
          phone: input.phone ?? null,
          email: input.email ?? null,
          address: input.address ?? null,
          notes: input.notes ?? null,
        },
        include: withCount,
      })
      await audit(tx, actor, 'supplier.create', 'Supplier', row.id, { name: row.name })
      return toSupplierDto(row)
    })
  }

  async update(id: string, input: SupplierPatch, actor: SessionUser): Promise<SupplierDto> {
    const current = await this.db.supplier.findUnique({ where: { id }, select: { id: true } })
    if (!current) throw notFound('Supplier')
    const data: Prisma.SupplierUpdateInput = {}
    if (input.name !== undefined) data.name = input.name
    // An emptied field arrives as a present key with value undefined: clear it
    for (const f of TEXT_FIELDS) if (f in input) data[f] = input[f] ?? null
    return this.db.$transaction(async (tx) => {
      const row = await tx.supplier.update({ where: { id }, data, include: withCount })
      await audit(tx, actor, 'supplier.update', 'Supplier', id, changes(input))
      return toSupplierDto(row)
    })
  }

  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.supplier.findUnique({ where: { id }, include: withCount })
    if (!current) throw notFound('Supplier')
    if (current._count.purchases > 0) throw inUse('This supplier has purchase orders')
    await this.db.$transaction(async (tx) => {
      await tx.supplier.delete({ where: { id } })
      await audit(tx, actor, 'supplier.delete', 'Supplier', id, { name: current.name })
    })
  }
}
