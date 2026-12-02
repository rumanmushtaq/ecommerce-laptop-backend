import { Prisma } from '@prisma/client'

/** True for a unique-constraint violation (P2002), optionally only when it involves `field`. */
export function isUniqueViolation(e: unknown, field?: string): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') return false
  if (!field) return true
  const target = e.meta?.target
  const names = Array.isArray(target) ? target.map(String) : typeof target === 'string' ? [target] : []
  return names.length === 0 || names.some((n) => n === field || n.includes(field))
}
