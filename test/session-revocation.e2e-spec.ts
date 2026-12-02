import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { config } from '../src/config'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, PASSWORD, lastMailTo, linkToken, makeUser, registerShopper, resetDb, signIn, signInShopper, startApp } from './helpers'

const NEW_PASSWORD = 'a-brand-new-passphrase'
/** Access tokens carry whole-second issue times; wait past the second so "issued before the change" is measurable. */
const nextSecond = () => new Promise((r) => setTimeout(r, 1100))

describe('password changes end existing access tokens at once', () => {
  let app: INestApplication
  let db: PrismaService
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
  })
  afterAll(async () => {
    await app.close()
  })

  it('admin: after a reset, an access cookie from another device gets 401', async () => {
    await makeUser(db, { email: 'device@noctis.pk', name: 'Two Devices' })
    const laptop = await signIn(app, 'device@noctis.pk')
    expect((await laptop.get('/auth/me')).status).toBe(200)
    await nextSecond()

    await http().post('/auth/forgot-password').set(CSRF).send({ email: 'device@noctis.pk' })
    const token = linkToken(lastMailTo(app, 'device@noctis.pk'), `${config.ADMIN_ORIGIN.replace(/\/+$/, '')}/reset-password`)
    expect((await http().post('/auth/reset-password').set(CSRF).send({ token, password: NEW_PASSWORD })).status).toBe(204)

    const me = await laptop.get('/auth/me')
    expect(me.status).toBe(401)
    expect(me.body.code).toBe('UNAUTHENTICATED')
    expect((await signIn(app, 'device@noctis.pk', NEW_PASSWORD).then((a) => a.get('/auth/me'))).status).toBe(200)
  })

  it('admin: change-password keeps this device signed in and signs the other one out', async () => {
    await makeUser(db, { email: 'change@noctis.pk', name: 'Changer' })
    const phone = await signIn(app, 'change@noctis.pk')
    const laptop = await signIn(app, 'change@noctis.pk')
    await nextSecond()

    const res = await laptop.post('/auth/change-password').set(CSRF).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
    expect(res.status).toBe(204)
    expect((await laptop.get('/auth/me')).status).toBe(200)
    expect((await phone.get('/auth/me')).status).toBe(401)
    expect((await phone.post('/auth/refresh').set(CSRF)).status).toBe(401)
  })

  it('shopper: change-password keeps this device signed in and signs the other one out', async () => {
    const { agent: laptop } = await registerShopper(app, { email: 'two@mail.com', phone: '0311 2223334' })
    const phone = await signInShopper(app, 'two@mail.com')
    await nextSecond()

    const res = await laptop.post('/account/change-password').set(CSRF).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
    expect(res.status).toBe(204)
    expect((await laptop.get('/account/me')).status).toBe(200)
    expect((await phone.get('/account/me')).status).toBe(401)
  })

  it('shopper: after a reset, an old access cookie gets 401', async () => {
    const { agent } = await registerShopper(app, { email: 'reset-shopper@mail.com', phone: '0322 5556667' })
    await nextSecond()
    await http().post('/account/forgot-password').set(CSRF).send({ email: 'reset-shopper@mail.com' })
    const token = linkToken(lastMailTo(app, 'reset-shopper@mail.com'), `${config.WEB_ORIGIN.replace(/\/+$/, '')}/account/reset-password`)
    expect((await http().post('/account/reset-password').set(CSRF).send({ token, password: NEW_PASSWORD })).status).toBe(204)
    expect((await agent.get('/account/me')).status).toBe(401)
  })

  it('rejects an email longer than 254 characters on login and register', async () => {
    const long = `${'a'.repeat(250)}@mail.com`
    const login = await http().post('/auth/login').set(CSRF).send({ email: long, password: PASSWORD })
    expect(login.status).toBe(400)
    expect(login.body.code).toBe('VALIDATION')
    expect(login.body.fields.email).toMatch(/254/)
    const reg = await http().post('/account/register').set(CSRF).send({ name: 'Long', email: long, phone: '0333 1112223', password: PASSWORD })
    expect(reg.status).toBe(400)
    expect(reg.body.fields.email).toMatch(/254/)
  })
})
