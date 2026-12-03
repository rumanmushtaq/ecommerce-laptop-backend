import type { INestApplication } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import request from 'supertest'
import { createApp } from '../src/create-app'
import { hashPassword } from '../src/auth/password'
import { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, PASSWORD, SHOPPER, resetDb } from './helpers'

// Own app instance with the production limit (5 per minute per IP, counted per route).
describe('login throttle', () => {
  let app: INestApplication
  let db: PrismaService

  beforeAll(async () => {
    app = await createApp()
    db = app.get(PrismaService)
    await resetDb(db)
  })
  afterAll(async () => {
    await app.close()
  })

  it('answers the 6th login attempt in a minute with 429', async () => {
    const attempt = () =>
      request(app.getHttpServer()).post('/auth/login').set(CSRF).send({ email: 'nobody@noctis.pk', password: 'wrong-password' })
    for (let i = 0; i < 5; i++) expect((await attempt()).status).toBe(401)
    const sixth = await attempt()
    expect(sixth.status).toBe(429)
    expect(sixth.body).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' })
  })

  it('does not throttle other auth routes', async () => {
    for (let i = 0; i < 7; i++) expect((await request(app.getHttpServer()).get('/auth/me')).status).toBe(401)
  })

  async function expectSixthIs429(send: () => Promise<request.Response>, okStatus: number) {
    for (let i = 0; i < 5; i++) expect((await send()).status).toBe(okStatus)
    const sixth = await send()
    expect(sixth.status).toBe(429)
    expect(sixth.body).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' })
  }

  it('limits POST /auth/forgot-password', async () => {
    await expectSixthIs429(() => request(app.getHttpServer()).post('/auth/forgot-password').set(CSRF).send({ email: 'nobody@noctis.pk' }), 204)
  })

  it('limits POST /account/login (its own bucket, not shared with /auth/login)', async () => {
    await expectSixthIs429(
      () => request(app.getHttpServer()).post('/account/login').set(CSRF).send({ email: 'nobody@mail.com', password: 'wrong-password' }),
      401,
    )
  })

  it('limits POST /account/forgot-password', async () => {
    await expectSixthIs429(() => request(app.getHttpServer()).post('/account/forgot-password').set(CSRF).send({ email: 'nobody@mail.com' }), 204)
  })

  it('limits POST /account/register (validation failures count too)', async () => {
    await expectSixthIs429(() => request(app.getHttpServer()).post('/account/register').set(CSRF).send({}), 400)
  })

  it('limits POST /account/resend-verification', async () => {
    const customer = await db.customer.create({
      data: { name: SHOPPER.name, email: SHOPPER.email, phone: '+923001234567', passwordHash: await hashPassword(PASSWORD) },
    })
    // /account/login is already used up above, so sign the access cookie directly.
    const access = await app.get(JwtService).signAsync({ sub: customer.id, kind: 'customer' })
    await expectSixthIs429(() => request(app.getHttpServer()).post('/account/resend-verification').set(CSRF).set('Cookie', `nc_at=${access}`), 204)
  })
  it('limits POST /auth/reset-password and /account/reset-password (guessing links)', async () => {
    const bad = { token: 'x'.repeat(43), password: 'a-brand-new-passphrase' }
    await expectSixthIs429(() => request(app.getHttpServer()).post('/auth/reset-password').set(CSRF).send(bad), 400)
    await expectSixthIs429(() => request(app.getHttpServer()).post('/account/reset-password').set(CSRF).send(bad), 400)
  })
})

describe('client IP behind a proxy', () => {
  const login = (app: INestApplication, ip: string) =>
    request(app.getHttpServer()).post('/auth/login').set(CSRF).set('X-Forwarded-For', ip).send({ email: 'nobody@noctis.pk', password: 'wrong-password' })

  it('counts each shopper separately when the proxy is trusted (Vercel)', async () => {
    const app = await createApp({ trustProxy: true })
    try {
      for (let i = 0; i < 5; i++) expect((await login(app, '203.0.113.7')).status).toBe(401)
      expect((await login(app, '203.0.113.7')).status).toBe(429)
      expect((await login(app, '198.51.100.9')).status).toBe(401)
    } finally {
      await app.close()
    }
  })

  it('ignores X-Forwarded-For when the proxy is not trusted, so it cannot be used to dodge the limit', async () => {
    const app = await createApp({ trustProxy: false })
    try {
      for (let i = 0; i < 5; i++) expect((await login(app, `203.0.113.${i}`)).status).toBe(401)
      expect((await login(app, '198.51.100.9')).status).toBe(429)
    } finally {
      await app.close()
    }
  })
})
