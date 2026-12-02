import type { Prisma } from '@prisma/client'
import type { SessionUser } from '../shared'

/** Adds the AuditLog row for a write. Call it inside the write's transaction. */
export function audit(
  tx: Prisma.TransactionClient,
  actor: SessionUser,
  action: string,
  entity: string,
  entityId: string,
  data?: Prisma.InputJsonValue,
): Promise<unknown> {
  return tx.auditLog.create({ data: { userId: actor.id, action, entity, entityId, ...(data === undefined ? {} : { data }) } })
}

/** A parsed PATCH body as audit data: keys that were emptied (present but undefined) are recorded as null. */
export function changes(input: object): Prisma.InputJsonObject {
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v === undefined ? null : v])) as Prisma.InputJsonObject
}
