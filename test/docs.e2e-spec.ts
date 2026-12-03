import type { INestApplication } from '@nestjs/common'
import express from 'express'
import request from 'supertest'
import { createApp } from '../src/create-app'
import { buildOpenApi, docsEnabled, docsGate } from '../src/docs/swagger'

describe('API docs', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await createApp()
  })
  afterAll(async () => {
    await app.close()
  })

  it('documents request bodies and query parameters from the zod schemas', () => {
    const doc = buildOpenApi(app) as unknown as { paths: Record<string, Record<string, any>> }
    const login = doc.paths['/auth/login'].post
    expect(login.tags).toEqual(['auth'])
    expect(login.requestBody.content['application/json'].schema).toMatchObject({
      type: 'object',
      required: ['email', 'password'],
      properties: { email: { type: 'string' }, password: { type: 'string' } },
    })
    const names = doc.paths['/expenses'].get.parameters.map((p: { name: string }) => p.name)
    expect(names).toEqual(expect.arrayContaining(['page', 'from', 'to', 'categoryId', 'paymentMethod']))
  })

  it('is off under test, open in development, and in production only with a password', () => {
    expect(docsEnabled({ NODE_ENV: 'test', DOCS_PASSWORD: 'long-enough-pass' })).toBe(false)
    expect(docsEnabled({ NODE_ENV: 'development', DOCS_PASSWORD: undefined })).toBe(true)
    expect(docsEnabled({ NODE_ENV: 'production', DOCS_PASSWORD: undefined })).toBe(false)
    expect(docsEnabled({ NODE_ENV: 'production', DOCS_PASSWORD: 'long-enough-pass' })).toBe(true)
  })

  it('asks for the docs password with basic auth', async () => {
    const server = express()
    server.use('/docs', docsGate('admin', 'long-enough-pass'))
    server.get('/docs', (_req, res) => res.send('docs'))
    const none = await request(server).get('/docs')
    expect(none.status).toBe(401)
    expect(none.headers['www-authenticate']).toContain('Basic')
    expect((await request(server).get('/docs').auth('admin', 'wrong')).status).toBe(401)
    expect((await request(server).get('/docs').auth('someone', 'long-enough-pass')).status).toBe(401)
    expect((await request(server).get('/docs').auth('admin', 'long-enough-pass')).text).toBe('docs')
  })
})
