import { createHash } from 'node:crypto'
import { JwtService } from '@nestjs/jwt'
import { hashPassword, verifyPassword } from './password'
import { AuthService } from './auth.service'
import { hashToken, newRefreshToken } from './tokens'
import type { MailService } from '../mail/mail.service'
import type { PrismaService } from '../prisma/prisma.service'

describe('password', () => {
  it('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('correct-horse')
    expect(hash).toMatch(/^\$argon2id\$/)
    expect(await verifyPassword(hash, 'correct-horse')).toBe(true)
    expect(await verifyPassword(hash, 'wrong-horse')).toBe(false)
  })

  it('returns false for a malformed hash instead of throwing', async () => {
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false)
  })
})

describe('refresh tokens', () => {
  it('are 32 random bytes in base64url', () => {
    const a = newRefreshToken()
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(a, 'base64url')).toHaveLength(32)
    expect(newRefreshToken()).not.toBe(a)
  })

  it('are stored as SHA-256 hex', () => {
    expect(hashToken('abc')).toBe(createHash('sha256').update('abc').digest('hex'))
  })
})

describe('AuthService.login', () => {
  async function serviceWith(user: object | null) {
    const db = {
      user: { findUnique: jest.fn().mockResolvedValue(user), update: jest.fn() },
      refreshToken: { create: jest.fn() },
    }
    const service = new AuthService(db as unknown as PrismaService, new JwtService({ secret: 'x'.repeat(40) }), {} as MailService)
    return { service, db }
  }

  it('fails the same way for an unknown email and a wrong password', async () => {
    const user = { id: 'u1', name: 'A', email: 'a@b.pk', role: 'OWNER', active: true, passwordHash: await hashPassword('right-password') }
    const unknown = await (await serviceWith(null)).service.login({ email: 'x@b.pk', password: 'right-password' }).catch((e) => e)
    const { service, db } = await serviceWith(user)
    const wrong = await service.login({ email: 'a@b.pk', password: 'wrong-password' }).catch((e) => e)
    expect(unknown.getResponse()).toEqual(wrong.getResponse())
    expect(wrong.getResponse()).toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' })
    expect(db.refreshToken.create).not.toHaveBeenCalled()
  })

  it('issues tokens and stamps lastLoginAt for a good login', async () => {
    const user = { id: 'u1', name: 'A', email: 'a@b.pk', role: 'OWNER', active: true, passwordHash: await hashPassword('right-password') }
    const { service, db } = await serviceWith(user)
    const out = await service.login({ email: 'a@b.pk', password: 'right-password' })
    expect(out.user).toEqual({ id: 'u1', name: 'A', email: 'a@b.pk', role: 'OWNER' })
    expect(db.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: { lastLoginAt: expect.any(Date) } }))
    const stored = db.refreshToken.create.mock.calls[0][0].data
    expect(stored.tokenHash).toBe(hashToken(out.tokens.refreshToken))
  })

  it("signs access tokens with kind 'user'", async () => {
    const user = { id: 'u1', name: 'A', email: 'a@b.pk', role: 'OWNER', active: true, passwordHash: await hashPassword('right-password') }
    const { service } = await serviceWith(user)
    const out = await service.login({ email: 'a@b.pk', password: 'right-password' })
    expect(new JwtService({ secret: 'x'.repeat(40) }).decode(out.tokens.accessToken)).toMatchObject({ sub: 'u1', role: 'OWNER', kind: 'user' })
  })
})

describe('AuthService.userFromAccessToken', () => {
  const jwt = new JwtService({ secret: 'x'.repeat(40) })
  const user = { id: 'u1', name: 'A', email: 'a@b.pk', role: 'OWNER', active: true }
  const service = new AuthService(
    { user: { findUnique: jest.fn().mockResolvedValue(user) } } as unknown as PrismaService,
    jwt,
    {} as MailService,
  )

  it("accepts kind 'user'", async () => {
    expect(await service.userFromAccessToken(jwt.sign({ sub: 'u1', role: 'OWNER', kind: 'user' }))).toMatchObject({ id: 'u1' })
  })

  it("refuses a shopper token (kind 'customer') and a token without kind", async () => {
    for (const payload of [{ sub: 'u1', kind: 'customer' }, { sub: 'u1', role: 'OWNER' }]) {
      const err = await service.userFromAccessToken(jwt.sign(payload)).catch((e) => e)
      expect(err.getResponse()).toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' })
    }
  })
})
