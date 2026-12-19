import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { CSRF, startApp } from './helpers'

describe('health, errors and CSRF', () => {
  let app: INestApplication

  beforeAll(async () => {
    ;({ app } = await startApp())
  })
  afterAll(async () => {
    await app.close()
  })

  it('GET / answers 200 without touching the database (host health checks)', async () => {
    const res = await request(app.getHttpServer()).get('/')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ name: 'Noctis API', ok: true, health: '/health' })
  })

  it('sends security headers: no framing, no sniffing, no referrer, and a CSP that allows nothing', async () => {
    for (const path of ['/', '/health', '/nope']) {
      const res = await request(app.getHttpServer()).get(path)
      expect(res.headers['x-frame-options']).toBe('DENY')
      expect(res.headers['x-content-type-options']).toBe('nosniff')
      expect(res.headers['referrer-policy']).toBe('no-referrer')
      expect(res.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'")
      expect(res.headers['x-powered-by']).toBeUndefined()
    }
  })

  it('GET /health reports the database is reachable', async () => {
    const res = await request(app.getHttpServer()).get('/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, db: true })
  })

  it('rejects a POST without the CSRF header with 403 CSRF', async () => {
    const res = await request(app.getHttpServer()).post('/health')
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ statusCode: 403, code: 'CSRF' })
    expect(typeof res.body.message).toBe('string')
  })

  it('rejects a wrong CSRF header value', async () => {
    const res = await request(app.getHttpServer()).delete('/health').set('x-noctis-csrf', 'yes')
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('CSRF')
  })

  it('lets a mutating request with the header through to routing', async () => {
    const res = await request(app.getHttpServer()).post('/health').set(CSRF)
    expect(res.status).toBe(404)
    expect(res.body).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' })
  })

  it('returns unknown routes in the shared error shape', async () => {
    const res = await request(app.getHttpServer()).get('/nope')
    expect(res.status).toBe(404)
    expect(Object.keys(res.body).sort()).toEqual(['code', 'message', 'statusCode'])
  })

  it('turns malformed JSON into a 400 error body', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set(CSRF)
      .set('content-type', 'application/json')
      .send('{"email":')
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ statusCode: 400, code: 'BAD_REQUEST' })
  })
})
