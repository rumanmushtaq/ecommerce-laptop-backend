import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { CONTENT_DEFAULTS, CONTENT_KEYS, CONTENT_SCHEMAS, readContent } from '../shared'
import type { ContentKey, SessionUser, SiteContentEntry, SiteContentMap } from '../shared'
import { ApiException } from '../common/api-exception'
import { audit } from '../common/audit'
import { validationBody } from '../common/zod-issues'
import { PrismaService } from '../prisma/prisma.service'
import { WebRevalidator } from './revalidate'

export function isContentKey(key: string): key is ContentKey {
  return (CONTENT_KEYS as string[]).includes(key)
}

const unknownKey = () => new ApiException(404, 'NOT_FOUND', 'Unknown content block')

type StoredRow = { key: string; value: Prisma.JsonValue; updatedAt: Date }

/** A stored row as an entry; a missing or broken row is the default with updatedAt null. */
function toEntry<K extends ContentKey>(key: K, row: StoredRow | undefined): SiteContentEntry<K> {
  const valid = row !== undefined && CONTENT_SCHEMAS[key].safeParse(row.value).success
  return { key, value: readContent(key, row?.value), updatedAt: valid ? row.updatedAt.toISOString() : null }
}

/** Editable website blocks (SiteContent rows), always answered in their schema's shape. */
@Injectable()
export class ContentService {
  constructor(
    private readonly db: PrismaService,
    private readonly revalidator: WebRevalidator,
  ) {}

  private async rows(): Promise<Map<string, StoredRow>> {
    const rows = await this.db.siteContent.findMany({ where: { key: { in: CONTENT_KEYS } } })
    return new Map(rows.map((r) => [r.key, r]))
  }

  /** Public: every key, stored value or default. */
  async map(): Promise<SiteContentMap> {
    const rows = await this.rows()
    return Object.fromEntries(CONTENT_KEYS.map((k) => [k, readContent(k, rows.get(k)?.value)])) as SiteContentMap
  }

  async list(): Promise<{ items: SiteContentEntry[] }> {
    const rows = await this.rows()
    return { items: CONTENT_KEYS.map((k) => toEntry(k, rows.get(k))) }
  }

  async put(key: string, body: unknown, actor: SessionUser): Promise<SiteContentEntry> {
    if (!isContentKey(key)) throw unknownKey()
    const parsed = CONTENT_SCHEMAS[key].safeParse(body)
    if (!parsed.success) {
      const err = validationBody(parsed.error.issues)
      throw new ApiException(400, err.code, err.message, err.fields)
    }
    const value = parsed.data as Prisma.InputJsonValue
    const row = await this.db.$transaction(async (tx) => {
      const saved = await tx.siteContent.upsert({ where: { key }, create: { key, value }, update: { value } })
      await audit(tx, actor, 'content.update', 'SiteContent', key, value)
      return saved
    })
    await this.revalidator.revalidate()
    return toEntry(key, row)
  }

  /** Back to the default: the row is removed. */
  async reset(key: string, actor: SessionUser): Promise<SiteContentEntry> {
    if (!isContentKey(key)) throw unknownKey()
    const removed = await this.db.$transaction(async (tx) => {
      const { count } = await tx.siteContent.deleteMany({ where: { key } })
      if (count > 0) await audit(tx, actor, 'content.reset', 'SiteContent', key)
      return count
    })
    if (removed > 0) await this.revalidator.revalidate()
    return { key, value: CONTENT_DEFAULTS[key], updatedAt: null }
  }
}
