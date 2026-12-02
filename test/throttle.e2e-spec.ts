import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { createApp } from '../src/create-app'
import { CSRF } from './helpers'

// Own app instance with the production limit (5 logins per minute per IP).
describe('login throttle', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await createApp()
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
})
