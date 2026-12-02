import { Injectable } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import type { LoginInput, SessionUser } from '../shared'
import { ApiException } from '../common/api-exception'
import { PrismaService } from '../prisma/prisma.service'
import { hashPassword, verifyPassword } from './password'
import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS, hashToken, newRefreshToken } from './tokens'
import type { AccessPayload, IssuedTokens } from './tokens'

interface UserRow {
  id: string
  name: string
  email: string
  role: SessionUser['role']
}

export function toSessionUser(u: UserRow): SessionUser {
  return { id: u.id, name: u.name, email: u.email, role: u.role }
}

const invalidCredentials = () => new ApiException(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect')
const unauthenticated = (message = 'Please sign in') => new ApiException(401, 'UNAUTHENTICATED', message)

@Injectable()
export class AuthService {
  /** Verified against when the email is unknown, so both failures take about as long. */
  private dummyHash?: Promise<string>

  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async login(input: LoginInput): Promise<{ user: SessionUser; tokens: IssuedTokens }> {
    const user = await this.db.user.findUnique({ where: { email: input.email } })
    if (!user) {
      this.dummyHash ??= hashPassword('noctis-timing-equaliser')
      await verifyPassword(await this.dummyHash, input.password)
      throw invalidCredentials()
    }
    const ok = await verifyPassword(user.passwordHash, input.password)
    if (!ok || !user.active) throw invalidCredentials()

    await this.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })
    return { user: toSessionUser(user), tokens: await this.issueTokens(user) }
  }

  /** Rotates the refresh token. Reusing a revoked token revokes every token of that user. */
  async refresh(raw: string | undefined): Promise<{ user: SessionUser; tokens: IssuedTokens }> {
    if (!raw) throw unauthenticated()
    const row = await this.db.refreshToken.findUnique({ where: { tokenHash: hashToken(raw) }, include: { user: true } })
    if (!row) throw unauthenticated()

    if (row.revokedAt) {
      await this.revokeAll(row.userId)
      throw unauthenticated('Your session has ended. Please sign in again')
    }
    if (row.expiresAt.getTime() <= Date.now() || !row.user.active) throw unauthenticated()

    // Revoke only if still live, so two concurrent uses cannot both rotate.
    const { count } = await this.db.refreshToken.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date() },
    })
    if (count !== 1) {
      await this.revokeAll(row.userId)
      throw unauthenticated('Your session has ended. Please sign in again')
    }
    return { user: toSessionUser(row.user), tokens: await this.issueTokens(row.user) }
  }

  async logout(raw: string | undefined): Promise<void> {
    if (!raw) return
    await this.db.refreshToken.updateMany({ where: { tokenHash: hashToken(raw), revokedAt: null }, data: { revokedAt: new Date() } })
  }

  async revokeAll(userId: string): Promise<void> {
    await this.db.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } })
  }

  /** Access cookie → current user from the database (so role changes and disabling apply at once). */
  async userFromAccessToken(token: string | undefined): Promise<SessionUser> {
    if (!token) throw unauthenticated()
    let payload: AccessPayload
    try {
      payload = await this.jwt.verifyAsync<AccessPayload>(token, { algorithms: ['HS256'] })
    } catch {
      throw unauthenticated()
    }
    const user = await this.db.user.findUnique({ where: { id: payload.sub } })
    if (!user || !user.active) throw unauthenticated()
    return toSessionUser(user)
  }

  private async issueTokens(user: UserRow): Promise<IssuedTokens> {
    const payload: AccessPayload = { sub: user.id, role: user.role }
    const accessToken = await this.jwt.signAsync(payload, { expiresIn: ACCESS_TTL_SECONDS, algorithm: 'HS256' })
    const refreshToken = newRefreshToken()
    await this.db.refreshToken.create({
      data: { userId: user.id, tokenHash: hashToken(refreshToken), expiresAt: new Date(Date.now() + REFRESH_TTL_SECONDS * 1000) },
    })
    return { accessToken, refreshToken }
  }
}
