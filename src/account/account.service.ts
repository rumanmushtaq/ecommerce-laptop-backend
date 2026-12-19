import { Injectable } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { Prisma } from '@prisma/client'
import type { Customer } from '@prisma/client'
import type {
  ChangePasswordInput,
  CustomerProfileInput,
  CustomerRegisterInput,
  ForgotPasswordInput,
  LoginInput,
  ResetPasswordInput,
  SessionCustomer,
  VerifyEmailInput,
} from '../shared'
import { unauthenticated, wrongPassword } from '../auth/auth.service'
import { consumeAuthToken, findLiveAuthToken, invalidToken, issueAuthToken, tokenLink } from '../auth/one-time-tokens'
import { hashPassword, verifyPassword } from '../auth/password'
import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS, RESET_TTL_SECONDS, VERIFY_TTL_SECONDS, hashToken, newRefreshToken, issuedBeforePasswordChange } from '../auth/tokens'
import type { CustomerAccessPayload, IssuedTokens } from '../auth/tokens'
import { ApiException } from '../common/api-exception'
import { config } from '../config'
import { MailService } from '../mail/mail.service'
import { passwordResetEmail, verifyEmailEmail } from '../mail/templates'
import { PrismaService } from '../prisma/prisma.service'

export function toSessionCustomer(c: Customer): SessionCustomer {
  return { id: c.id, name: c.name, email: c.email ?? '', phone: c.phone, emailVerified: c.emailVerifiedAt !== null }
}

const EMAIL_TAKEN = 'An account with this email already exists'
const PHONE_TAKEN = 'This phone number is already used by another account'

const invalidCredentials = () => new ApiException(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect')
const emailTaken = () => new ApiException(409, 'EMAIL_TAKEN', EMAIL_TAKEN, { email: EMAIL_TAKEN })
const phoneTaken = () => new ApiException(409, 'PHONE_TAKEN', PHONE_TAKEN, { phone: PHONE_TAKEN })

/** Unique-constraint violation → which Customer field ('email' / 'phone'), else undefined. */
function takenField(e: unknown): 'email' | 'phone' | undefined {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') return undefined
  const target = JSON.stringify(e.meta?.target ?? '')
  return target.includes('email') ? 'email' : target.includes('phone') ? 'phone' : undefined
}

/** Shopper accounts. Mirrors AuthService (admin) with its own tables, cookies and token kind. */
@Injectable()
export class AccountService {
  /** Verified against when the email is unknown, so both failures take about as long. */
  private dummyHash?: Promise<string>

  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
  ) {}

  /**
   * Creates an account and signs it in. A guest who checked out before (same phone, no password)
   * has that row claimed, so the id carries over. Knowing a phone number proves nothing, so the guest's
   * earlier orders show in the account only after the shopper verifies an email matching those orders
   * (see TrackingService.shopperOrders and `registeredAt`).
   */
  async register(input: CustomerRegisterInput): Promise<{ customer: SessionCustomer; tokens: IssuedTokens }> {
    const [byPhone, byEmail] = await Promise.all([
      this.db.customer.findUnique({ where: { phone: input.phone } }),
      this.db.customer.findUnique({ where: { email: input.email } }),
    ])
    const fields: Record<string, string> = {}
    if (byEmail?.passwordHash) fields.email = EMAIL_TAKEN
    if (byPhone?.passwordHash) fields.phone = PHONE_TAKEN
    if (fields.email) throw new ApiException(409, 'EMAIL_TAKEN', EMAIL_TAKEN, fields)
    if (fields.phone) throw new ApiException(409, 'PHONE_TAKEN', PHONE_TAKEN, fields)

    const passwordHash = await hashPassword(input.password)
    const now = new Date()
    const data = { name: input.name, email: input.email, passwordHash, emailVerifiedAt: null, lastLoginAt: now, registeredAt: now }
    let row: Customer
    try {
      row = await this.db.$transaction(async (tx) => {
        // A guest row with this email but another phone is not an account: the new account takes the email.
        if (byEmail && byEmail.id !== byPhone?.id) {
          await tx.customer.updateMany({ where: { id: byEmail.id, passwordHash: null }, data: { email: null } })
        }
        if (!byPhone) return tx.customer.create({ data: { ...data, phone: input.phone } })
        // Claim the guest row only while it still has no password (two sign-ups racing for one phone).
        const { count } = await tx.customer.updateMany({ where: { id: byPhone.id, passwordHash: null }, data })
        if (count !== 1) throw phoneTaken()
        return tx.customer.findUniqueOrThrow({ where: { id: byPhone.id } })
      })
    } catch (e) {
      const field = takenField(e)
      if (field === 'email') throw emailTaken()
      if (field === 'phone') throw phoneTaken()
      throw e
    }

    await this.sendVerification(row)
    return { customer: toSessionCustomer(row), tokens: await this.issueTokens(row) }
  }

  async login(input: LoginInput): Promise<{ customer: SessionCustomer; tokens: IssuedTokens }> {
    const customer = await this.db.customer.findUnique({ where: { email: input.email } })
    if (!customer?.passwordHash) {
      this.dummyHash ??= hashPassword('noctis-timing-equaliser')
      await verifyPassword(await this.dummyHash, input.password)
      throw invalidCredentials()
    }
    if (!(await verifyPassword(customer.passwordHash, input.password))) throw invalidCredentials()

    await this.db.customer.update({ where: { id: customer.id }, data: { lastLoginAt: new Date() } })
    return { customer: toSessionCustomer(customer), tokens: await this.issueTokens(customer) }
  }

  /** Rotates the refresh token. Reusing a revoked token revokes every token of that shopper. */
  async refresh(raw: string | undefined): Promise<{ customer: SessionCustomer; tokens: IssuedTokens }> {
    if (!raw) throw unauthenticated()
    const row = await this.db.customerRefreshToken.findUnique({ where: { tokenHash: hashToken(raw) }, include: { customer: true } })
    if (!row) throw unauthenticated()

    if (row.revokedAt) {
      await this.revokeAll(row.customerId)
      throw unauthenticated('Your session has ended. Please sign in again')
    }
    if (row.expiresAt.getTime() <= Date.now() || !row.customer.passwordHash) throw unauthenticated()

    // Revoke only if still live, so two concurrent uses cannot both rotate.
    const { count } = await this.db.customerRefreshToken.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date() },
    })
    if (count !== 1) {
      await this.revokeAll(row.customerId)
      throw unauthenticated('Your session has ended. Please sign in again')
    }
    return { customer: toSessionCustomer(row.customer), tokens: await this.issueTokens(row.customer) }
  }

  async logout(raw: string | undefined): Promise<void> {
    if (!raw) return
    await this.db.customerRefreshToken.updateMany({ where: { tokenHash: hashToken(raw), revokedAt: null }, data: { revokedAt: new Date() } })
  }

  async revokeAll(customerId: string): Promise<void> {
    await this.db.customerRefreshToken.updateMany({ where: { customerId, revokedAt: null }, data: { revokedAt: new Date() } })
  }

  /** Access cookie → current shopper from the database. Admin tokens are refused. */
  async customerFromAccessToken(token: string | undefined): Promise<SessionCustomer> {
    if (!token) throw unauthenticated()
    let payload: CustomerAccessPayload
    try {
      payload = await this.jwt.verifyAsync<CustomerAccessPayload>(token, { algorithms: ['HS256'] })
    } catch {
      throw unauthenticated()
    }
    if (payload.kind !== 'customer' || typeof payload.sub !== 'string') throw unauthenticated()
    const customer = await this.db.customer.findUnique({ where: { id: payload.sub } })
    if (!customer?.passwordHash) throw unauthenticated()
    if (issuedBeforePasswordChange(payload.iat, customer.passwordChangedAt)) throw unauthenticated('Your password was changed. Please sign in again')
    return toSessionCustomer(customer)
  }

  async updateProfile(current: SessionCustomer, input: CustomerProfileInput): Promise<SessionCustomer> {
    const data: Prisma.CustomerUpdateInput = {}
    if (input.name !== undefined) data.name = input.name
    if (input.phone !== undefined && input.phone !== current.phone) {
      const other = await this.db.customer.findUnique({ where: { phone: input.phone }, select: { id: true } })
      if (other) throw phoneTaken()
      data.phone = input.phone
    }
    try {
      return toSessionCustomer(await this.db.customer.update({ where: { id: current.id }, data }))
    } catch (e) {
      if (takenField(e) === 'phone') throw phoneTaken()
      throw e
    }
  }

  /** Checks the current password, stores the new one, ends every session and returns fresh tokens for this one. */
  async changePassword(current: SessionCustomer, input: ChangePasswordInput): Promise<IssuedTokens> {
    const customer = await this.db.customer.findUnique({ where: { id: current.id } })
    if (!customer?.passwordHash) throw unauthenticated()
    if (!(await verifyPassword(customer.passwordHash, input.currentPassword))) throw wrongPassword()
    const passwordHash = await hashPassword(input.newPassword)
    await this.db.$transaction([
      this.db.customer.update({ where: { id: customer.id }, data: { passwordHash, passwordChangedAt: new Date() } }),
      this.db.customerRefreshToken.updateMany({ where: { customerId: customer.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ])
    return this.issueTokens(customer)
  }

  /** Emails a 30-minute reset link. Silent for unknown emails and guest rows (no enumeration). */
  async forgotPassword(input: ForgotPasswordInput): Promise<void> {
    const customer = await this.db.customer.findUnique({ where: { email: input.email } })
    if (!customer?.passwordHash || !customer.email) return
    const token = await issueAuthToken(this.db, 'RESET_PASSWORD', { customerId: customer.id }, RESET_TTL_SECONDS)
    const url = tokenLink(config.WEB_ORIGIN, '/account/reset-password', token)
    void this.mail.send({ to: customer.email, ...passwordResetEmail(customer.name, url) })
  }

  /** Sets a new password from an emailed link and ends every session. The link also proves the inbox, so the email counts as verified. */
  async resetPassword(input: ResetPasswordInput): Promise<void> {
    await findLiveAuthToken(this.db, 'RESET_PASSWORD', 'customer', input.token) // before argon2, so junk tokens stay cheap
    const passwordHash = await hashPassword(input.password)
    await this.db.$transaction(async (tx) => {
      const token = await consumeAuthToken(tx, 'RESET_PASSWORD', 'customer', input.token)
      const customer = await tx.customer.findUnique({ where: { id: token.customerId! } })
      if (!customer?.passwordHash) throw invalidToken()
      await tx.customer.update({
        where: { id: customer.id },
        data: { passwordHash, passwordChangedAt: new Date(), emailVerifiedAt: customer.emailVerifiedAt ?? new Date() },
      })
      await tx.customerRefreshToken.updateMany({ where: { customerId: customer.id, revokedAt: null }, data: { revokedAt: new Date() } })
    })
  }

  /** Marks the email verified from an emailed link (works signed out). */
  async verifyEmail(input: VerifyEmailInput): Promise<SessionCustomer> {
    const customer = await this.db.$transaction(async (tx) => {
      const token = await consumeAuthToken(tx, 'VERIFY_EMAIL', 'customer', input.token)
      const row = await tx.customer.findUnique({ where: { id: token.customerId! } })
      if (!row?.passwordHash) throw invalidToken()
      if (row.emailVerifiedAt) return row
      return tx.customer.update({ where: { id: row.id }, data: { emailVerifiedAt: new Date() } })
    })
    return toSessionCustomer(customer)
  }

  /** New 48-hour verification link (the previous one stops working). Nothing to do once verified. */
  async resendVerification(current: SessionCustomer): Promise<void> {
    const customer = await this.db.customer.findUnique({ where: { id: current.id } })
    if (!customer || customer.emailVerifiedAt) return
    await this.sendVerification(customer)
  }

  private async sendVerification(customer: Customer): Promise<void> {
    if (!customer.email) return
    const token = await issueAuthToken(this.db, 'VERIFY_EMAIL', { customerId: customer.id }, VERIFY_TTL_SECONDS)
    const url = tokenLink(config.WEB_ORIGIN, '/account/verify-email', token)
    void this.mail.send({ to: customer.email, ...verifyEmailEmail(customer.name, url) })
  }

  private async issueTokens(customer: Customer): Promise<IssuedTokens> {
    const payload: CustomerAccessPayload = { sub: customer.id, kind: 'customer' }
    const accessToken = await this.jwt.signAsync(payload, { expiresIn: ACCESS_TTL_SECONDS, algorithm: 'HS256' })
    const refreshToken = newRefreshToken()
    await this.db.customerRefreshToken.create({
      data: { customerId: customer.id, tokenHash: hashToken(refreshToken), expiresAt: new Date(Date.now() + REFRESH_TTL_SECONDS * 1000) },
    })
    return { accessToken, refreshToken }
  }
}
