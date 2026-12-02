import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { hashToken } from '../src/auth/tokens'
import { config } from '../src/config'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, PASSWORD, lastMailTo, linkToken, makeUser, outbox, resetDb, setCookies, signIn, startApp } from './helpers'

const NEW_PASSWORD = 'a-brand-new-passphrase'

describe('admin password reset and change', () => {
  let app: INestApplication
  let db: PrismaService
  const http = () => request(app.getHttpServer())
  const resetLink = `${config.ADMIN_ORIGIN.replace(/\/+$/, '')}/reset-password`
  const login = (email: string, password: string) => http().post('/auth/login').set(CSRF).send({ email, password })

  /** Asks for a reset link and returns its token. */
  async function requestReset(email: string): Promise<string> {
    const res = await http().post('/auth/forgot-password').set(CSRF).send({ email })
    expect(res.status).toBe(204)
    return linkToken(lastMailTo(app, email), resetLink)
  }

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    await makeUser(db, { email: 'owner@noctis.pk', name: 'Ayesha Owner', role: 'OWNER' })
    await makeUser(db, { email: 'gone@noctis.pk', name: 'Former Staff', active: false })
  })
  beforeEach(() => {
    outbox(app).length = 0
  })
  afterAll(async () => {
    await app.close()
  })

  describe('POST /auth/forgot-password → /auth/reset-password', () => {
    it('emails a single-use 30-minute link; the reset swaps the password and ends every session', async () => {
      await makeUser(db, { email: 'reset@noctis.pk', name: 'Reset Me' })
      const before = setCookies(await login('reset@noctis.pk', PASSWORD))

      const res = await http().post('/auth/forgot-password').set(CSRF).send({ email: '  Reset@Noctis.PK ' })
      expect(res.status).toBe(204)
      expect(res.text).toBe('')
      expect(outbox(app)).toHaveLength(1)
      const mail = lastMailTo(app, 'reset@noctis.pk')
      expect(mail.subject).toMatch(/reset/i)
      expect(mail.text).toContain('Hi Reset Me')
      const token = linkToken(mail, resetLink)
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)

      // stored only as SHA-256, expiring in 30 minutes
      const row = await db.authToken.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } })
      expect(row).toMatchObject({ purpose: 'RESET_PASSWORD', customerId: null, usedAt: null })
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(30 * 60 * 1000)

      const reset = await http().post('/auth/reset-password').set(CSRF).send({ token, password: NEW_PASSWORD })
      expect(reset.status).toBe(204)

      expect((await login('reset@noctis.pk', PASSWORD)).status).toBe(401)
      expect((await login('reset@noctis.pk', NEW_PASSWORD)).status).toBe(200)
      const oldRefresh = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${before.nx_rt.value}`)
      expect(oldRefresh.status).toBe(401)

      const user = await db.user.findUniqueOrThrow({ where: { email: 'reset@noctis.pk' } })
      const audit = await db.auditLog.findMany({ where: { entityId: user.id, action: 'user.password_reset' } })
      expect(audit).toHaveLength(1)
      expect(audit[0]).toMatchObject({ userId: user.id, entity: 'User' })

      // single use
      const again = await http().post('/auth/reset-password').set(CSRF).send({ token, password: 'yet-another-password' })
      expect(again.status).toBe(400)
      expect(again.body).toEqual({ statusCode: 400, code: 'INVALID_TOKEN', message: expect.any(String) })
    })

    it('answers 204 with no email for an unknown address and for a disabled user', async () => {
      for (const email of ['nobody@noctis.pk', 'gone@noctis.pk']) {
        const res = await http().post('/auth/forgot-password').set(CSRF).send({ email })
        expect(res.status).toBe(204)
      }
      expect(outbox(app)).toHaveLength(0)
      expect(await db.authToken.count({ where: { user: { email: 'gone@noctis.pk' } } })).toBe(0)
    })

    it('is INVALID_TOKEN for an expired link and leaves the password alone', async () => {
      await makeUser(db, { email: 'late@noctis.pk' })
      const token = await requestReset('late@noctis.pk')
      await db.authToken.update({ where: { tokenHash: hashToken(token) }, data: { expiresAt: new Date(Date.now() - 1000) } })
      const res = await http().post('/auth/reset-password').set(CSRF).send({ token, password: NEW_PASSWORD })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('INVALID_TOKEN')
      expect((await login('late@noctis.pk', PASSWORD)).status).toBe(200)
    })

    it('is INVALID_TOKEN for an unknown token', async () => {
      const res = await http().post('/auth/reset-password').set(CSRF).send({ token: 'x'.repeat(43), password: NEW_PASSWORD })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('INVALID_TOKEN')
    })

    it('only the newest link works when several were requested', async () => {
      await makeUser(db, { email: 'twice@noctis.pk' })
      const first = await requestReset('twice@noctis.pk')
      const second = await requestReset('twice@noctis.pk')
      expect(second).not.toBe(first)
      const old = await http().post('/auth/reset-password').set(CSRF).send({ token: first, password: NEW_PASSWORD })
      expect(old.body.code).toBe('INVALID_TOKEN')
      expect((await http().post('/auth/reset-password').set(CSRF).send({ token: second, password: NEW_PASSWORD })).status).toBe(204)
    })

    it('refuses a link once the user was disabled', async () => {
      await makeUser(db, { email: 'fired@noctis.pk' })
      const token = await requestReset('fired@noctis.pk')
      await db.user.update({ where: { email: 'fired@noctis.pk' }, data: { active: false } })
      const res = await http().post('/auth/reset-password').set(CSRF).send({ token, password: NEW_PASSWORD })
      expect(res.body.code).toBe('INVALID_TOKEN')
    })

    it('validates the new password and keeps the link usable after a VALIDATION error', async () => {
      await makeUser(db, { email: 'weak@noctis.pk' })
      const token = await requestReset('weak@noctis.pk')
      const weak = await http().post('/auth/reset-password').set(CSRF).send({ token, password: 'short' })
      expect(weak.status).toBe(400)
      expect(weak.body.code).toBe('VALIDATION')
      expect(Object.keys(weak.body.fields)).toEqual(['password'])
      const long = await http().post('/auth/reset-password').set(CSRF).send({ token, password: 'x'.repeat(129) })
      expect(long.body.code).toBe('VALIDATION')
      expect((await http().post('/auth/reset-password').set(CSRF).send({ token, password: NEW_PASSWORD })).status).toBe(204)
    })

    it('validates the email and token shape', async () => {
      const email = await http().post('/auth/forgot-password').set(CSRF).send({ email: 'not-an-email' })
      expect(email.status).toBe(400)
      expect(email.body.fields).toHaveProperty('email')
      const token = await http().post('/auth/reset-password').set(CSRF).send({ token: 'x'.repeat(201), password: NEW_PASSWORD })
      expect(token.status).toBe(400)
      expect(token.body.fields).toHaveProperty('token')
    })

    it('needs the CSRF header', async () => {
      const res = await http().post('/auth/forgot-password').send({ email: 'owner@noctis.pk' })
      expect(res.status).toBe(403)
      expect(outbox(app)).toHaveLength(0)
    })
  })

  describe('POST /auth/change-password', () => {
    it('is 400 WRONG_PASSWORD with fields.currentPassword for a wrong current password', async () => {
      const agent = await signIn(app, 'owner@noctis.pk')
      const res = await agent.post('/auth/change-password').set(CSRF).send({ currentPassword: 'not-my-password', newPassword: NEW_PASSWORD })
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ statusCode: 400, code: 'WRONG_PASSWORD', fields: { currentPassword: expect.any(String) } })
      expect((await login('owner@noctis.pk', PASSWORD)).status).toBe(200)
    })

    it('ends other sessions while this one keeps working with rotated cookies', async () => {
      await makeUser(db, { email: 'change@noctis.pk' })
      const other = setCookies(await login('change@noctis.pk', PASSWORD))
      const agent = await signIn(app, 'change@noctis.pk')

      const res = await agent.post('/auth/change-password').set(CSRF).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
      expect(res.status).toBe(204)
      expect(Object.keys(setCookies(res)).sort()).toEqual(['nx_at', 'nx_rt'])

      expect((await agent.get('/auth/me')).status).toBe(200)
      expect((await agent.post('/auth/refresh').set(CSRF)).status).toBe(200)
      expect((await agent.get('/auth/me')).status).toBe(200)

      const otherRefresh = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${other.nx_rt.value}`)
      expect(otherRefresh.status).toBe(401)

      expect((await login('change@noctis.pk', PASSWORD)).status).toBe(401)
      expect((await login('change@noctis.pk', NEW_PASSWORD)).status).toBe(200)
      const user = await db.user.findUniqueOrThrow({ where: { email: 'change@noctis.pk' } })
      expect(await db.auditLog.count({ where: { entityId: user.id, action: 'user.password_change' } })).toBe(1)
    })

    it('rejects a weak or unchanged new password with VALIDATION', async () => {
      const agent = await signIn(app, 'owner@noctis.pk')
      const weak = await agent.post('/auth/change-password').set(CSRF).send({ currentPassword: PASSWORD, newPassword: 'short' })
      expect(weak.status).toBe(400)
      expect(weak.body.code).toBe('VALIDATION')
      expect(weak.body.fields).toHaveProperty('newPassword')
      const same = await agent.post('/auth/change-password').set(CSRF).send({ currentPassword: PASSWORD, newPassword: PASSWORD })
      expect(same.body.code).toBe('VALIDATION')
      expect(same.body.fields).toHaveProperty('newPassword')
    })

    it('is 401 when signed out', async () => {
      const res = await http().post('/auth/change-password').set(CSRF).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
      expect(res.status).toBe(401)
      expect(res.body.code).toBe('UNAUTHENTICATED')
    })
  })
})
