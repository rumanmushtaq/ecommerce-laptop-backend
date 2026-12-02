import { createHash } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import request from 'supertest'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, PASSWORD, makeUser, resetDb, setCookies, signIn, startApp } from './helpers'

describe('auth', () => {
  let app: INestApplication
  let db: PrismaService
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    await makeUser(db, { email: 'owner@noctis.pk', name: 'Ayesha Owner', role: 'OWNER' })
    await makeUser(db, { email: 'staff@noctis.pk', name: 'Bilal Staff', role: 'STAFF' })
    await makeUser(db, { email: 'gone@noctis.pk', name: 'Former Staff', active: false })
  })
  afterAll(async () => {
    await app.close()
  })

  describe('POST /auth/login', () => {
    it('returns the session user and sets both auth cookies', async () => {
      const res = await http().post('/auth/login').set(CSRF).send({ email: '  Owner@Noctis.PK ', password: PASSWORD })
      expect(res.status).toBe(200)
      const owner = await db.user.findUniqueOrThrow({ where: { email: 'owner@noctis.pk' } })
      expect(res.body).toEqual({ id: owner.id, name: 'Ayesha Owner', email: 'owner@noctis.pk', role: 'OWNER' })

      const cookies = setCookies(res)
      expect(Object.keys(cookies).sort()).toEqual(['nx_at', 'nx_rt'])
      for (const c of Object.values(cookies)) {
        expect(c.attrs).toEqual(expect.arrayContaining(['Path=/', 'HttpOnly', 'SameSite=Lax']))
        expect(c.attrs).not.toContain('Secure')
      }
      expect(cookies.nx_at.attrs).toContain('Max-Age=900')
      expect(cookies.nx_rt.attrs).toContain(`Max-Age=${30 * 24 * 60 * 60}`)

      // refresh token: 32 random bytes as base64url, stored only as its SHA-256
      expect(cookies.nx_rt.value).toMatch(/^[A-Za-z0-9_-]{43}$/)
      const hash = createHash('sha256').update(cookies.nx_rt.value).digest('hex')
      const stored = await db.refreshToken.findUnique({ where: { tokenHash: hash } })
      expect(stored).toMatchObject({ userId: owner.id, revokedAt: null })
      expect(await db.refreshToken.count({ where: { tokenHash: cookies.nx_rt.value } })).toBe(0)

      expect(owner.lastLoginAt).not.toBeNull()
      expect(Date.now() - owner.lastLoginAt!.getTime()).toBeLessThan(10_000)
    })

    it('gives the same 401 for a wrong password and an unknown email', async () => {
      const wrong = await http().post('/auth/login').set(CSRF).send({ email: 'owner@noctis.pk', password: 'not-the-password' })
      const unknown = await http().post('/auth/login').set(CSRF).send({ email: 'nobody@noctis.pk', password: PASSWORD })
      expect(wrong.status).toBe(401)
      expect(unknown.status).toBe(401)
      expect(wrong.body).toEqual({ statusCode: 401, code: 'INVALID_CREDENTIALS', message: expect.any(String) })
      expect(unknown.body).toEqual(wrong.body)
      expect(wrong.headers['set-cookie']).toBeUndefined()
    })

    it('refuses an inactive user even with the right password', async () => {
      const res = await http().post('/auth/login').set(CSRF).send({ email: 'gone@noctis.pk', password: PASSWORD })
      expect(res.status).toBe(401)
      expect(res.body.code).toBe('INVALID_CREDENTIALS')
    })

    it('validates the body with field errors', async () => {
      const res = await http().post('/auth/login').set(CSRF).send({ email: 'not-an-email', password: '' })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('VALIDATION')
      expect(Object.keys(res.body.fields).sort()).toEqual(['email', 'password'])
    })

    it('needs the CSRF header', async () => {
      const res = await http().post('/auth/login').send({ email: 'owner@noctis.pk', password: PASSWORD })
      expect(res.status).toBe(403)
      expect(res.body.code).toBe('CSRF')
    })
  })

  describe('GET /auth/me', () => {
    it('returns the user for a valid access cookie', async () => {
      const agent = await signIn(app, 'staff@noctis.pk')
      const res = await agent.get('/auth/me')
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ email: 'staff@noctis.pk', name: 'Bilal Staff', role: 'STAFF' })
      expect(Object.keys(res.body).sort()).toEqual(['email', 'id', 'name', 'role'])
    })

    it('is 401 UNAUTHENTICATED without a cookie or with a bad one', async () => {
      const none = await http().get('/auth/me')
      expect(none.status).toBe(401)
      expect(none.body.code).toBe('UNAUTHENTICATED')
      const bad = await http().get('/auth/me').set('Cookie', 'nx_at=garbage')
      expect(bad.status).toBe(401)
      expect(bad.body.code).toBe('UNAUTHENTICATED')
    })

    it('is 401 for an expired access token', async () => {
      const staff = await db.user.findUniqueOrThrow({ where: { email: 'staff@noctis.pk' } })
      const jwt = app.get(JwtService)
      const expired = await jwt.signAsync({ sub: staff.id, role: staff.role, exp: Math.floor(Date.now() / 1000) - 5 })
      const res = await http().get('/auth/me').set('Cookie', `nx_at=${expired}`)
      expect(res.status).toBe(401)
      expect(res.body.code).toBe('UNAUTHENTICATED')
    })

    it('is 401 for a token signed with another secret', async () => {
      const staff = await db.user.findUniqueOrThrow({ where: { email: 'staff@noctis.pk' } })
      const forged = new JwtService({ secret: 'some-other-secret-that-is-long-enough' }).sign({ sub: staff.id, role: 'OWNER' })
      const res = await http().get('/auth/me').set('Cookie', `nx_at=${forged}`)
      expect(res.status).toBe(401)
    })
  })

  describe('POST /auth/refresh', () => {
    it('rotates both cookies and revokes the old refresh token', async () => {
      const login = await http().post('/auth/login').set(CSRF).send({ email: 'owner@noctis.pk', password: PASSWORD })
      const first = setCookies(login)

      const res = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${first.nx_rt.value}`)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ email: 'owner@noctis.pk', role: 'OWNER' })
      const second = setCookies(res)
      expect(Object.keys(second).sort()).toEqual(['nx_at', 'nx_rt'])
      expect(second.nx_rt.value).not.toBe(first.nx_rt.value)

      const oldRow = await db.refreshToken.findUniqueOrThrow({
        where: { tokenHash: createHash('sha256').update(first.nx_rt.value).digest('hex') },
      })
      expect(oldRow.revokedAt).not.toBeNull()

      const me = await http().get('/auth/me').set('Cookie', `nx_at=${second.nx_at.value}`)
      expect(me.status).toBe(200)
    })

    it('treats reuse of a rotated token as theft: 401 and every token of the user revoked', async () => {
      const login = await http().post('/auth/login').set(CSRF).send({ email: 'staff@noctis.pk', password: PASSWORD })
      const first = setCookies(login).nx_rt.value
      const rotated = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${first}`)
      const second = setCookies(rotated).nx_rt.value

      const reuse = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${first}`)
      expect(reuse.status).toBe(401)
      expect(reuse.body.code).toBe('UNAUTHENTICATED')

      const staff = await db.user.findUniqueOrThrow({ where: { email: 'staff@noctis.pk' } })
      expect(await db.refreshToken.count({ where: { userId: staff.id, revokedAt: null } })).toBe(0)

      const afterTheft = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${second}`)
      expect(afterTheft.status).toBe(401)
    })

    it('is 401 without a refresh cookie or with an unknown one', async () => {
      expect((await http().post('/auth/refresh').set(CSRF)).status).toBe(401)
      expect((await http().post('/auth/refresh').set(CSRF).set('Cookie', 'nx_rt=unknown-token')).status).toBe(401)
    })

    it('is 401 for an expired refresh token', async () => {
      const login = await http().post('/auth/login').set(CSRF).send({ email: 'staff@noctis.pk', password: PASSWORD })
      const raw = setCookies(login).nx_rt.value
      await db.refreshToken.update({
        where: { tokenHash: createHash('sha256').update(raw).digest('hex') },
        data: { expiresAt: new Date(Date.now() - 1000) },
      })
      const res = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${raw}`)
      expect(res.status).toBe(401)
    })

    it('refuses a user who was made inactive after signing in', async () => {
      await makeUser(db, { email: 'leaving@noctis.pk' })
      const login = await http().post('/auth/login').set(CSRF).send({ email: 'leaving@noctis.pk', password: PASSWORD })
      const cookies = setCookies(login)
      await db.user.update({ where: { email: 'leaving@noctis.pk' }, data: { active: false } })

      const res = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${cookies.nx_rt.value}`)
      expect(res.status).toBe(401)
      const me = await http().get('/auth/me').set('Cookie', `nx_at=${cookies.nx_at.value}`)
      expect(me.status).toBe(401)
    })
  })

  describe('POST /auth/logout', () => {
    it('returns 204, clears both cookies and revokes the refresh token', async () => {
      const login = await http().post('/auth/login').set(CSRF).send({ email: 'owner@noctis.pk', password: PASSWORD })
      const raw = setCookies(login).nx_rt.value

      const res = await http().post('/auth/logout').set(CSRF).set('Cookie', `nx_rt=${raw}`)
      expect(res.status).toBe(204)
      const cleared = setCookies(res)
      expect(Object.keys(cleared).sort()).toEqual(['nx_at', 'nx_rt'])
      for (const c of Object.values(cleared)) {
        expect(c.value).toBe('')
        expect(c.attrs.some((a) => a.startsWith('Expires=Thu, 01 Jan 1970'))).toBe(true)
      }

      const row = await db.refreshToken.findUniqueOrThrow({
        where: { tokenHash: createHash('sha256').update(raw).digest('hex') },
      })
      expect(row.revokedAt).not.toBeNull()
      expect((await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${raw}`)).status).toBe(401)
    })

    it('still returns 204 when there is no session', async () => {
      expect((await http().post('/auth/logout').set(CSRF)).status).toBe(204)
    })
  })
})
