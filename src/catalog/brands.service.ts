import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { BrandDto, SessionUser, brandSchema, brandUpdateSchema } from '../shared'
import { audit, changes } from '../common/audit'
import { isUniqueViolation } from '../common/prisma-errors'
import { PrismaService } from '../prisma/prisma.service'
import { toBrandDto } from './catalog.mappers'
import { inUse, nameTaken, notFound, slugTaken } from './errors'
import { deriveSlug } from './slug'

type BrandData = z.output<typeof brandSchema>
type BrandPatch = z.output<typeof brandUpdateSchema>

const withCount = { _count: { select: { products: true } } } as const

function logoColumns(logo: BrandData['logo']): { logoUrl?: string | null; logoPublicId?: string | null } {
  if (logo === undefined) return {}
  if (logo === null) return { logoUrl: null, logoPublicId: null }
  return { logoUrl: logo.url, logoPublicId: logo.publicId ?? null }
}

@Injectable()
export class BrandsService {
  constructor(private readonly db: PrismaService) {}

  async list(): Promise<{ items: BrandDto[] }> {
    const rows = await this.db.brand.findMany({ orderBy: { name: 'asc' }, include: withCount })
    return { items: rows.map(toBrandDto) }
  }

  /** Brand names are unique ignoring case ("ASUS" and "Asus" are the same brand). */
  private async assertNameFree(name: string, exceptId?: string): Promise<void> {
    const clash = await this.db.brand.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } })
    if (clash && clash.id !== exceptId) throw nameTaken()
  }

  private async brandSlug(name: string, slug: string | undefined, exceptId?: string): Promise<string> {
    if (slug === undefined) {
      return deriveSlug(name, 'brand', async (prefix) =>
        (await this.db.brand.findMany({ where: { slug: { startsWith: prefix } }, select: { slug: true } })).map((r) => r.slug),
      )
    }
    const clash = await this.db.brand.findUnique({ where: { slug }, select: { id: true } })
    if (clash && clash.id !== exceptId) throw slugTaken()
    return slug
  }

  private mapUnique(e: unknown): unknown {
    if (isUniqueViolation(e, 'slug')) return slugTaken()
    if (isUniqueViolation(e, 'name')) return nameTaken()
    return e
  }

  async create(input: BrandData, actor: SessionUser): Promise<BrandDto> {
    await this.assertNameFree(input.name)
    const slug = await this.brandSlug(input.name, input.slug)
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.brand.create({ data: { name: input.name, slug, ...logoColumns(input.logo) }, include: withCount })
        await audit(tx, actor, 'brand.create', 'Brand', row.id, { name: row.name, slug })
        return toBrandDto(row)
      })
    } catch (e) {
      throw this.mapUnique(e)
    }
  }

  async update(id: string, input: BrandPatch, actor: SessionUser): Promise<BrandDto> {
    const current = await this.db.brand.findUnique({ where: { id } })
    if (!current) throw notFound('Brand')
    const data: Prisma.BrandUpdateInput = { ...logoColumns(input.logo) }
    if (input.name !== undefined && input.name !== current.name) {
      await this.assertNameFree(input.name, id)
      data.name = input.name
    }
    if (input.slug !== undefined && input.slug !== current.slug) data.slug = await this.brandSlug(current.name, input.slug, id)
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.brand.update({ where: { id }, data, include: withCount })
        await audit(tx, actor, 'brand.update', 'Brand', id, changes(input))
        return toBrandDto(row)
      })
    } catch (e) {
      throw this.mapUnique(e)
    }
  }

  async remove(id: string, actor: SessionUser): Promise<void> {
    const current = await this.db.brand.findUnique({ where: { id }, include: withCount })
    if (!current) throw notFound('Brand')
    if (current._count.products > 0) throw inUse('This brand still has products (archived ones count too)')
    await this.db.$transaction(async (tx) => {
      await tx.brand.delete({ where: { id } })
      await audit(tx, actor, 'brand.delete', 'Brand', id, { name: current.name })
    })
  }
}
