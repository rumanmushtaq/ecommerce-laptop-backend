import { Injectable } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import type { ChangePasswordInput, ForgotPasswordInput, LoginInput, ResetPasswordInput, SessionUser } from '../shared'
import { ApiException } from '../common/api-exception'
import { config } from '../config'
import { MailService } from '../mail/mail.service'
import { passwordResetEmail } from '../mail/templates'
import { PrismaService } from '../prisma/prisma.service'
import { consumeAuthToken, findLiveAuthToken, invalidToken, issueAuthToken, tokenLink } from './one-time-tokens'
import { hashPassword, verifyPassword } from './password'
import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS, RESET_TTL_SECONDS, hashToken, issuedBeforePasswordChange, newRefreshToken } from './tokens'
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
export const unauthenticated = (message = 'Please sign in') => new ApiException(401, 'UNAUTHENTICATED', message)
export const wrongPassword = () =>
  new ApiException(400, 'WRONG_PASSWORD', 'Your current password is incorrect', { currentPassword: 'Your current password is incorrect' })

@Injectable()
export class AuthService {
  /** Verified against when the email is unknown, so both failures take about as long. */
  private dummyHash?: Promise<string>

  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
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

  /** Emails a 30-minute reset link to an active user. Silent for unknown and disabled emails (no enumeration). */
  async forgotPassword(input: ForgotPasswordInput): Promise<void> {
    const user = await this.db.user.findUnique({ where: { email: input.email } })
    if (!user || !user.active) return
    const token = await issueAuthToken(this.db, 'RESET_PASSWORD', { userId: user.id }, RESET_TTL_SECONDS)
    void this.mail.send({ to: user.email, ...passwordResetEmail(user.name, tokenLink(config.ADMIN_ORIGIN, '/reset-password', token)) })
  }

  /** Sets a new password from an emailed link and ends every session of that user. */
  async resetPassword(input: ResetPasswordInput): Promise<void> {
    await findLiveAuthToken(this.db, 'RESET_PASSWORD', 'user', input.token) // before argon2, so junk tokens stay cheap
    const passwordHash = await hashPassword(input.password)
    await this.db.$transaction(async (tx) => {
      const token = await consumeAuthToken(tx, 'RESET_PASSWORD', 'user', input.token)
      const user = await tx.user.findUnique({ where: { id: token.userId! } })
      if (!user || !user.active) throw invalidToken()
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date() } })
      await tx.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } })
      await tx.auditLog.create({ data: { userId: user.id, action: 'user.password_reset', entity: 'User', entityId: user.id } })
    })
  }

  /** Checks the current password, stores the new one, ends every session and returns fresh tokens for this one. */
  async changePassword(actor: SessionUser, input: ChangePasswordInput): Promise<IssuedTokens> {
    const user = await this.db.user.findUnique({ where: { id: actor.id } })
    if (!user || !user.active) throw unauthenticated()
    if (!(await verifyPassword(user.passwordHash, input.currentPassword))) throw wrongPassword()
    const passwordHash = await hashPassword(input.newPassword)
    await this.db.$transaction([
      this.db.user.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date() } }),
      this.db.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.db.auditLog.create({ data: { userId: user.id, action: 'user.password_change', entity: 'User', entityId: user.id } }),
    ])
    return this.issueTokens(user)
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
    // A shopper's token is signed with the same secret: never accept it here.
    if (payload.kind !== 'user' || typeof payload.sub !== 'string') throw unauthenticated()
    const user = await this.db.user.findUnique({ where: { id: payload.sub } })
    if (!user || !user.active) throw unauthenticated()
    if (issuedBeforePasswordChange(payload.iat, user.passwordChangedAt)) throw unauthenticated('Your password was changed. Please sign in again')
    return toSessionUser(user)
  }

  private async issueTokens(user: UserRow): Promise<IssuedTokens> {
    const payload: AccessPayload = { sub: user.id, role: user.role, kind: 'user' }
    const accessToken = await this.jwt.signAsync(payload, { expiresIn: ACCESS_TTL_SECONDS, algorithm: 'HS256' })
    const refreshToken = newRefreshToken()
    await this.db.refreshToken.create({
      data: { userId: user.id, tokenHash: hashToken(refreshToken), expiresAt: new Date(Date.now() + REFRESH_TTL_SECONDS * 1000) },
    })
    return { accessToken, refreshToken }
  }
}
