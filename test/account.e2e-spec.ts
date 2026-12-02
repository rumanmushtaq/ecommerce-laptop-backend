import type { INestApplication } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import request from 'supertest'
import { hashPassword } from '../src/auth/password'
import { hashToken } from '../src/auth/tokens'
import { config } from '../src/config'
import type { PrismaService } from '../src/prisma/prisma.service'
import {
  CSRF,
  PASSWORD,
  SHOPPER,
  lastMailTo,
  linkToken,
  outbox,
  registerShopper,
  resetDb,
  setCookies,
  signInShopper,
  startApp,
} from './helpers'

const NEW_PASSWORD = 'a-brand-new-passphrase'

describe('shopper accounts', () => {
  let app: INestApplication
  let db: PrismaService
  const http = () => request(app.getHttpServer())
  const web = config.WEB_ORIGIN.replace(/\/+$/, '')
  const verifyLink = `${web}/account/verify-email`
  const resetLink = `${web}/account/reset-password`
  let n = 0
  /** A fresh, unused email and phone per test. */
  const fresh = () => {
    n++
    return { email: `shopper${n}@mail.com`, phone: `0301${String(1000000 + n).slice(-7)}` }
  }
  const e164 = (phone: string) => `+92${phone.replace(/\D/g, '').slice(-10)}`
  const login = (email: string, password = PASSWORD) => http().post('/account/login').set(CSRF).send({ email, password })

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
  })
  beforeEach(() => {
    outbox(app).length = 0
  })
  afterAll(async () => {
    await app.close()
  })

  describe('POST /account/register', () => {
    it('creates the account, sets nc_at/nc_rt and emails a 48-hour verification link', async () => {
      const res = await http().post('/account/register').set(CSRF).send(SHOPPER)
      expect(res.status).toBe(201)
      const row = await db.customer.findUniqueOrThrow({ where: { email: 'hina@mail.com' } })
      expect(res.body).toEqual({ id: row.id, name: 'Hina Shopper', email: 'hina@mail.com', phone: '+923001234567', emailVerified: false })
      expect(row.passwordHash).toMatch(/^\$argon2id\$/)
      expect(row.lastLoginAt).not.toBeNull()

      const cookies = setCookies(res)
      expect(Object.keys(cookies).sort()).toEqual(['nc_at', 'nc_rt'])
      for (const c of Object.values(cookies)) expect(c.attrs).toEqual(expect.arrayContaining(['Path=/', 'HttpOnly', 'SameSite=Lax']))
      expect(cookies.nc_at.attrs).toContain('Max-Age=900')
      expect(cookies.nc_rt.attrs).toContain(`Max-Age=${30 * 24 * 60 * 60}`)
      const session = await db.customerRefreshToken.findUniqueOrThrow({ where: { tokenHash: hashToken(cookies.nc_rt.value) } })
      expect(session).toMatchObject({ customerId: row.id, revokedAt: null })

      const me = await http().get('/account/me').set('Cookie', `nc_at=${cookies.nc_at.value}`)
      expect(me.status).toBe(200)
      expect(me.body).toEqual(res.body)

      expect(outbox(app)).toHaveLength(1)
      const mail = lastMailTo(app, 'hina@mail.com')
      const token = linkToken(mail, verifyLink)
      const stored = await db.authToken.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } })
      expect(stored).toMatchObject({ purpose: 'VERIFY_EMAIL', customerId: row.id, userId: null })
      expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(48 * 60 * 60 * 1000)
    })

    it('normalises the phone in any common format', async () => {
      for (const phone of ['+92 302 1112233', '0302-1112244', '923021112255', '(0302) 1112266']) {
        n++
        const { customer } = await registerShopper(app, { email: `fmt${n}@mail.com`, phone })
        expect(customer.phone).toBe(e164(phone))
        expect(customer.phone).toMatch(/^\+923\d{9}$/)
      }
    })

    it('normalises an email with capitals and spaces', async () => {
      const { phone } = fresh()
      const { customer } = await registerShopper(app, { email: '  Zara.Khan@Mail.COM ', phone })
      expect(customer.email).toBe('zara.khan@mail.com')
      expect((await login('ZARA.KHAN@mail.com')).status).toBe(200)
    })

    it('is 409 EMAIL_TAKEN (fields.email) for a used email, in any case', async () => {
      const { phone } = fresh()
      const res = await http().post('/account/register').set(CSRF).send({ ...SHOPPER, email: 'HINA@mail.com', phone })
      expect(res.status).toBe(409)
      expect(res.body).toEqual({ statusCode: 409, code: 'EMAIL_TAKEN', message: expect.any(String), fields: { email: expect.any(String) } })
    })

    it('is 409 PHONE_TAKEN (fields.phone) for a used phone in another format', async () => {
      const { email } = fresh()
      const res = await http().post('/account/register').set(CSRF).send({ ...SHOPPER, email, phone: '+92 300 123 4567' })
      expect(res.status).toBe(409)
      expect(res.body).toEqual({ statusCode: 409, code: 'PHONE_TAKEN', message: expect.any(String), fields: { phone: expect.any(String) } })
    })

    it('reports both fields when email and phone are both taken', async () => {
      const res = await http().post('/account/register').set(CSRF).send(SHOPPER)
      expect(res.status).toBe(409)
      expect(Object.keys(res.body.fields).sort()).toEqual(['email', 'phone'])
      expect(outbox(app)).toHaveLength(0)
    })

    it('claims a guest row with the same phone: same id, orders kept, new email wins', async () => {
      const { email, phone } = fresh()
      const guest = await db.customer.create({ data: { name: 'Guest Name', phone: e164(phone), email: 'old-guest@mail.com' } })
      const { customer } = await registerShopper(app, { name: 'Real Name', email, phone })
      expect(customer).toEqual({ id: guest.id, name: 'Real Name', email, phone: e164(phone), emailVerified: false })
      const row = await db.customer.findUniqueOrThrow({ where: { id: guest.id } })
      expect(row.passwordHash).not.toBeNull()
      expect(await db.customer.count({ where: { phone: e164(phone) } })).toBe(1)
      expect((await login(email)).status).toBe(200)
    })

    it('a guest row holding the email under another phone does not block registration', async () => {
      const a = fresh()
      const b = fresh()
      const guest = await db.customer.create({ data: { name: 'Guest', phone: e164(a.phone), email: b.email } })
      const { customer } = await registerShopper(app, { email: b.email, phone: b.phone })
      expect(customer.id).not.toBe(guest.id)
      expect((await db.customer.findUniqueOrThrow({ where: { id: guest.id } })).email).toBeNull()
    })

    it('validates every field, including overlong values', async () => {
      const empty = await http().post('/account/register').set(CSRF).send({})
      expect(empty.status).toBe(400)
      expect(empty.body.code).toBe('VALIDATION')
      expect(Object.keys(empty.body.fields).sort()).toEqual(['email', 'name', 'password', 'phone'])

      const bad = await http()
        .post('/account/register')
        .set(CSRF)
        .send({ name: 'x'.repeat(81), email: 'nope', phone: '042 35761234', password: 'x'.repeat(129) })
      expect(bad.body.code).toBe('VALIDATION')
      expect(Object.keys(bad.body.fields).sort()).toEqual(['email', 'name', 'password', 'phone'])
      const huge = await http().post('/account/register').set(CSRF).send({ ...SHOPPER, phone: '0'.repeat(5000) })
      expect(huge.body.code).toBe('VALIDATION')
    })

    it('needs the CSRF header', async () => {
      const res = await http().post('/account/register').send({ ...SHOPPER, ...fresh() })
      expect(res.status).toBe(403)
      expect(res.body.code).toBe('CSRF')
    })
  })

  describe('login, refresh, logout', () => {
    it('logs in with nc_* cookies and stamps lastLoginAt', async () => {
      const res = await login(' Hina@Mail.com ')
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ email: 'hina@mail.com', phone: '+923001234567' })
      expect(Object.keys(setCookies(res)).sort()).toEqual(['nc_at', 'nc_rt'])
    })

    it('gives the same 401 for a wrong password, an unknown email and a passwordless guest', async () => {
      const { phone } = fresh()
      await db.customer.create({ data: { name: 'Guest', phone: e164(phone), email: 'guest-only@mail.com' } })
      const wrong = await login('hina@mail.com', 'not-the-password')
      const unknown = await login('nobody@mail.com')
      const guest = await login('guest-only@mail.com')
      for (const r of [wrong, unknown, guest]) {
        expect(r.status).toBe(401)
        expect(r.body).toEqual({ statusCode: 401, code: 'INVALID_CREDENTIALS', message: expect.any(String) })
        expect(r.headers['set-cookie']).toBeUndefined()
      }
    })

    it('rotates on refresh and treats reuse of a rotated token as theft', async () => {
      const first = setCookies(await login('hina@mail.com')).nc_rt.value
      const rotated = await http().post('/account/refresh').set(CSRF).set('Cookie', `nc_rt=${first}`)
      expect(rotated.status).toBe(200)
      expect(rotated.body.email).toBe('hina@mail.com')
      const second = setCookies(rotated)
      expect(second.nc_rt.value).not.toBe(first)
      expect((await http().get('/account/me').set('Cookie', `nc_at=${second.nc_at.value}`)).status).toBe(200)

      const reuse = await http().post('/account/refresh').set(CSRF).set('Cookie', `nc_rt=${first}`)
      expect(reuse.status).toBe(401)
      expect(reuse.body.code).toBe('UNAUTHENTICATED')
      const customer = await db.customer.findUniqueOrThrow({ where: { email: 'hina@mail.com' } })
      expect(await db.customerRefreshToken.count({ where: { customerId: customer.id, revokedAt: null } })).toBe(0)
      expect((await http().post('/account/refresh').set(CSRF).set('Cookie', `nc_rt=${second.nc_rt.value}`)).status).toBe(401)
    })

    it('is 401 without, with an unknown or with an expired refresh cookie', async () => {
      expect((await http().post('/account/refresh').set(CSRF)).status).toBe(401)
      expect((await http().post('/account/refresh').set(CSRF).set('Cookie', 'nc_rt=unknown')).status).toBe(401)
      const raw = setCookies(await login('hina@mail.com')).nc_rt.value
      await db.customerRefreshToken.update({ where: { tokenHash: hashToken(raw) }, data: { expiresAt: new Date(Date.now() - 1000) } })
      const expired = await http().post('/account/refresh').set(CSRF).set('Cookie', `nc_rt=${raw}`)
      expect(expired.status).toBe(401)
      expect(Object.keys(setCookies(expired)).sort()).toEqual(['nc_at', 'nc_rt'])
    })

    it('logout clears the cookies and revokes the refresh token; 204 with no session too', async () => {
      const raw = setCookies(await login('hina@mail.com')).nc_rt.value
      const res = await http().post('/account/logout').set(CSRF).set('Cookie', `nc_rt=${raw}`)
      expect(res.status).toBe(204)
      const cleared = setCookies(res)
      expect(Object.keys(cleared).sort()).toEqual(['nc_at', 'nc_rt'])
      for (const c of Object.values(cleared)) expect(c.value).toBe('')
      expect((await http().post('/account/refresh').set(CSRF).set('Cookie', `nc_rt=${raw}`)).status).toBe(401)
      expect((await http().post('/account/logout').set(CSRF)).status).toBe(204)
    })

    it('GET /account/me is 401 signed out or with a bad cookie', async () => {
      expect((await http().get('/account/me')).status).toBe(401)
      const bad = await http().get('/account/me').set('Cookie', 'nc_at=garbage')
      expect(bad.status).toBe(401)
      expect(bad.body.code).toBe('UNAUTHENTICATED')
    })
  })

  describe('PATCH /account/me', () => {
    it('updates the name and the phone (normalised)', async () => {
      const { email, phone } = fresh()
      const { agent } = await registerShopper(app, { email, phone })
      const next = fresh().phone
      const res = await agent.patch('/account/me').set(CSRF).send({ name: '  Sana Malik ', phone: next.replace(/^0/, '+92 ') })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ name: 'Sana Malik', phone: e164(next), email })
      expect((await agent.get('/account/me')).body).toEqual(res.body)
    })

    it('accepts the current phone unchanged', async () => {
      const { email, phone } = fresh()
      const { agent } = await registerShopper(app, { email, phone })
      const res = await agent.patch('/account/me').set(CSRF).send({ phone })
      expect(res.status).toBe(200)
      expect(res.body.phone).toBe(e164(phone))
    })

    it('is 409 PHONE_TAKEN for a phone of another customer (account or guest)', async () => {
      const { email, phone } = fresh()
      const { agent } = await registerShopper(app, { email, phone })
      const res = await agent.patch('/account/me').set(CSRF).send({ phone: SHOPPER.phone })
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({ code: 'PHONE_TAKEN', fields: { phone: expect.any(String) } })

      const guestPhone = e164(fresh().phone)
      await db.customer.create({ data: { name: 'Guest', phone: guestPhone } })
      expect((await agent.patch('/account/me').set(CSRF).send({ phone: guestPhone })).body.code).toBe('PHONE_TAKEN')
    })

    it('validates: empty body, short or overlong name, bad phone; 401 signed out', async () => {
      const agent = await signInShopper(app, 'hina@mail.com')
      const empty = await agent.patch('/account/me').set(CSRF).send({})
      expect(empty.status).toBe(400)
      expect(empty.body.code).toBe('VALIDATION')
      for (const body of [{ name: 'A' }, { name: 'x'.repeat(81) }, { phone: '12345' }]) {
        expect((await agent.patch('/account/me').set(CSRF).send(body)).body.code).toBe('VALIDATION')
      }
      expect((await http().patch('/account/me').set(CSRF).send({ name: 'Someone' })).status).toBe(401)
    })
  })

  describe('POST /account/change-password', () => {
    it('ends other sessions, keeps this one with rotated cookies', async () => {
      const { email, phone } = fresh()
      const { agent } = await registerShopper(app, { email, phone })
      const other = setCookies(await login(email))

      const res = await agent.post('/account/change-password').set(CSRF).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
      expect(res.status).toBe(204)
      expect(Object.keys(setCookies(res)).sort()).toEqual(['nc_at', 'nc_rt'])
      expect((await agent.get('/account/me')).status).toBe(200)
      expect((await agent.post('/account/refresh').set(CSRF)).status).toBe(200)
      expect((await http().post('/account/refresh').set(CSRF).set('Cookie', `nc_rt=${other.nc_rt.value}`)).status).toBe(401)
      expect((await login(email)).status).toBe(401)
      expect((await login(email, NEW_PASSWORD)).status).toBe(200)
    })

    it('is 400 WRONG_PASSWORD with fields.currentPassword', async () => {
      const agent = await signInShopper(app, 'hina@mail.com')
      const res = await agent.post('/account/change-password').set(CSRF).send({ currentPassword: 'nope-nope', newPassword: NEW_PASSWORD })
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ code: 'WRONG_PASSWORD', fields: { currentPassword: expect.any(String) } })
    })
  })

  describe('POST /account/verify-email and /account/resend-verification', () => {
    it('flips emailVerified (signed out too); a reused link is INVALID_TOKEN', async () => {
      const { email, phone } = fresh()
      const { agent, customer } = await registerShopper(app, { email, phone })
      const token = linkToken(lastMailTo(app, email), verifyLink)

      const res = await http().post('/account/verify-email').set(CSRF).send({ token })
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ ...customer, emailVerified: true })
      expect((await agent.get('/account/me')).body.emailVerified).toBe(true)

      const again = await http().post('/account/verify-email').set(CSRF).send({ token })
      expect(again.status).toBe(400)
      expect(again.body.code).toBe('INVALID_TOKEN')
    })

    it('is INVALID_TOKEN for an expired, unknown or reset-purpose token', async () => {
      const { email, phone } = fresh()
      await registerShopper(app, { email, phone })
      const token = linkToken(lastMailTo(app, email), verifyLink)
      await db.authToken.update({ where: { tokenHash: hashToken(token) }, data: { expiresAt: new Date(Date.now() - 1000) } })
      expect((await http().post('/account/verify-email').set(CSRF).send({ token })).body.code).toBe('INVALID_TOKEN')
      expect((await http().post('/account/verify-email').set(CSRF).send({ token: 'y'.repeat(43) })).body.code).toBe('INVALID_TOKEN')

      await http().post('/account/forgot-password').set(CSRF).send({ email })
      const resetToken = linkToken(lastMailTo(app, email), resetLink)
      expect((await http().post('/account/verify-email').set(CSRF).send({ token: resetToken })).body.code).toBe('INVALID_TOKEN')
      const short = await http().post('/account/verify-email').set(CSRF).send({ token: 'short' })
      expect(short.body.code).toBe('VALIDATION')
    })

    it('resend sends a new link and retires the old one; nothing once verified; 401 signed out', async () => {
      const { email, phone } = fresh()
      const { agent } = await registerShopper(app, { email, phone })
      const first = linkToken(lastMailTo(app, email), verifyLink)

      const res = await agent.post('/account/resend-verification').set(CSRF)
      expect(res.status).toBe(204)
      expect(outbox(app)).toHaveLength(2)
      const second = linkToken(lastMailTo(app, email), verifyLink)
      expect(second).not.toBe(first)
      expect((await http().post('/account/verify-email').set(CSRF).send({ token: first })).body.code).toBe('INVALID_TOKEN')
      expect((await http().post('/account/verify-email').set(CSRF).send({ token: second })).status).toBe(200)

      expect((await agent.post('/account/resend-verification').set(CSRF)).status).toBe(204)
      expect(outbox(app)).toHaveLength(2)
      expect((await http().post('/account/resend-verification').set(CSRF)).status).toBe(401)
    })
  })

  describe('POST /account/forgot-password → /account/reset-password', () => {
    it('emails a link to the website; reset changes the password, ends sessions and verifies the email', async () => {
      const { email, phone } = fresh()
      await registerShopper(app, { email, phone })
      const session = setCookies(await login(email))

      const res = await http().post('/account/forgot-password').set(CSRF).send({ email: email.toUpperCase() })
      expect(res.status).toBe(204)
      const token = linkToken(lastMailTo(app, email), resetLink)
      const row = await db.authToken.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } })
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(30 * 60 * 1000)

      expect((await http().post('/account/reset-password').set(CSRF).send({ token, password: NEW_PASSWORD })).status).toBe(204)
      expect((await login(email)).status).toBe(401)
      const fresh2 = await login(email, NEW_PASSWORD)
      expect(fresh2.status).toBe(200)
      expect(fresh2.body.emailVerified).toBe(true)
      expect((await http().post('/account/refresh').set(CSRF).set('Cookie', `nc_rt=${session.nc_rt.value}`)).status).toBe(401)

      const reused = await http().post('/account/reset-password').set(CSRF).send({ token, password: 'another-password' })
      expect(reused.body.code).toBe('INVALID_TOKEN')
    })

    it('204 and no email for an unknown address or a passwordless guest', async () => {
      const { phone } = fresh()
      await db.customer.create({ data: { name: 'Guest', phone: e164(phone), email: 'guest-reset@mail.com' } })
      for (const email of ['nobody@mail.com', 'guest-reset@mail.com']) {
        expect((await http().post('/account/forgot-password').set(CSRF).send({ email })).status).toBe(204)
      }
      expect(outbox(app)).toHaveLength(0)
    })

    it('an admin reset token does not work for shoppers', async () => {
      const admin = await db.user.create({ data: { name: 'Admin', email: 'admin-x@noctis.pk', passwordHash: 'x' } })
      const raw = 'z'.repeat(43)
      await db.authToken.create({
        data: { purpose: 'RESET_PASSWORD', userId: admin.id, tokenHash: hashToken(raw), expiresAt: new Date(Date.now() + 60_000) },
      })
      const res = await http().post('/account/reset-password').set(CSRF).send({ token: raw, password: NEW_PASSWORD })
      expect(res.body.code).toBe('INVALID_TOKEN')
      const asAdmin = await http().post('/auth/reset-password').set(CSRF).send({ token: raw, password: NEW_PASSWORD })
      expect(asAdmin.status).toBe(204)
    })
  })

  describe('admin and shopper sessions stay apart', () => {
    let adminAccess: string
    let shopperAccess: string

    beforeAll(async () => {
      await db.user.create({ data: { name: 'Owner', email: 'owner-sep@noctis.pk', role: 'OWNER', passwordHash: await hashPassword(PASSWORD) } })
      const admin = await http().post('/auth/login').set(CSRF).send({ email: 'owner-sep@noctis.pk', password: PASSWORD })
      adminAccess = setCookies(admin).nx_at.value
      shopperAccess = setCookies(await login('hina@mail.com')).nc_at.value
    })

    it('an admin token is refused on /account/me (even in the nc_at cookie)', async () => {
      expect((await http().get('/account/me').set('Cookie', `nx_at=${adminAccess}`)).status).toBe(401)
      const swapped = await http().get('/account/me').set('Cookie', `nc_at=${adminAccess}`)
      expect(swapped.status).toBe(401)
      expect(swapped.body.code).toBe('UNAUTHENTICATED')
      expect((await http().get('/auth/me').set('Cookie', `nx_at=${adminAccess}`)).status).toBe(200)
    })

    it('a shopper token is refused on /auth/me and /users (even in the nx_at cookie)', async () => {
      for (const path of ['/auth/me', '/users']) {
        expect((await http().get(path).set('Cookie', `nc_at=${shopperAccess}`)).status).toBe(401)
        const swapped = await http().get(path).set('Cookie', `nx_at=${shopperAccess}`)
        expect(swapped.status).toBe(401)
        expect(swapped.body.code).toBe('UNAUTHENTICATED')
      }
      expect((await http().get('/account/me').set('Cookie', `nc_at=${shopperAccess}`)).status).toBe(200)
    })

    it('a shopper token cannot change an admin password, nor the reverse', async () => {
      const body = { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }
      expect((await http().post('/auth/change-password').set(CSRF).set('Cookie', `nx_at=${shopperAccess}`).send(body)).status).toBe(401)
      expect((await http().post('/account/change-password').set(CSRF).set('Cookie', `nc_at=${adminAccess}`).send(body)).status).toBe(401)
    })

    it('a token whose sub is a shopper id but kind is user is refused everywhere', async () => {
      const customer = await db.customer.findUniqueOrThrow({ where: { email: 'hina@mail.com' } })
      const forged = await app.get(JwtService).signAsync({ sub: customer.id, role: 'OWNER', kind: 'user' })
      expect((await http().get('/account/me').set('Cookie', `nc_at=${forged}`)).status).toBe(401)
      expect((await http().get('/auth/me').set('Cookie', `nx_at=${forged}`)).status).toBe(401)
    })
  })
})
