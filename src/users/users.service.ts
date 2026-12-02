import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { User } from '@prisma/client'
import type { CreateUserInput, SessionUser, TeamMember, UpdateUserInput } from '../shared'
import { ApiException } from '../common/api-exception'
import { PrismaService } from '../prisma/prisma.service'
import { hashPassword } from '../auth/password'

export function toTeamMember(u: User): TeamMember {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.active,
    lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
  }
}

const emailTaken = () => new ApiException(409, 'EMAIL_TAKEN', 'That email is already in use', { email: 'That email is already in use' })

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
}

@Injectable()
export class UsersService {
  constructor(private readonly db: PrismaService) {}

  async list(): Promise<{ items: TeamMember[] }> {
    const users = await this.db.user.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    return { items: users.map(toTeamMember) }
  }

  async create(input: CreateUserInput, actor: SessionUser): Promise<TeamMember> {
    if (await this.db.user.findUnique({ where: { email: input.email }, select: { id: true } })) throw emailTaken()
    const passwordHash = await hashPassword(input.password)
    try {
      const user = await this.db.$transaction(async (tx) => {
        const created = await tx.user.create({ data: { name: input.name, email: input.email, role: input.role, passwordHash } })
        await tx.auditLog.create({
          data: {
            userId: actor.id,
            action: 'user.create',
            entity: 'User',
            entityId: created.id,
            data: { name: created.name, email: created.email, role: created.role },
          },
        })
        return created
      })
      return toTeamMember(user)
    } catch (e) {
      if (isUniqueViolation(e)) throw emailTaken()
      throw e
    }
  }

  async update(id: string, input: UpdateUserInput, actor: SessionUser): Promise<TeamMember> {
    const target = await this.db.user.findUnique({ where: { id } })
    if (!target) throw new ApiException(404, 'NOT_FOUND', 'Team member not found')

    if (target.id === actor.id && ((input.role !== undefined && input.role !== target.role) || input.active === false)) {
      throw new ApiException(400, 'SELF_LOCK', 'You cannot change your own role or disable your own account')
    }

    const data: Prisma.UserUpdateInput = {}
    const changes: Record<string, unknown> = {}
    if (input.name !== undefined) data.name = changes.name = input.name
    if (input.role !== undefined) data.role = changes.role = input.role
    if (input.active !== undefined) data.active = changes.active = input.active
    if (input.password !== undefined) {
      data.passwordHash = await hashPassword(input.password)
      changes.passwordChanged = true
    }

    const user = await this.db.$transaction(async (tx) => {
      const updated = await tx.user.update({ where: { id }, data })
      if (input.active === false) {
        await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } })
      }
      await tx.auditLog.create({
        data: { userId: actor.id, action: 'user.update', entity: 'User', entityId: id, data: changes as Prisma.InputJsonObject },
      })
      return updated
    })
    return toTeamMember(user)
  }
}
