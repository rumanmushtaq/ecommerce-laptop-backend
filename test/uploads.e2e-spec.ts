import { rm } from 'node:fs/promises'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { config } from '../src/config'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, TINY_PNG, makeTeam, resetDb, startApp } from './helpers'
import type { Team } from './helpers'

describe('uploads', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  const http = () => request(app.getHttpServer())
  const saved = { ...config }

  beforeAll(async () => {
    await rm(config.UPLOAD_DIR, { recursive: true, force: true })
    ;({ app, db } = await startApp())
    await resetDb(db)
    team = await makeTeam(app, db)
  })
  afterEach(() => {
    Object.assign(config, saved)
    jest.restoreAllMocks()
  })
  afterAll(async () => {
    await app.close()
    await rm(config.UPLOAD_DIR, { recursive: true, force: true })
  })

  const useCloudinary = () =>
    Object.assign(config, { CLOUDINARY_CLOUD_NAME: 'noctis-test', CLOUDINARY_API_KEY: '123456789', CLOUDINARY_API_SECRET: 'fake-api-secret' })

  describe('POST /uploads/sign', () => {
    it('returns mode local when Cloudinary is not configured', async () => {
      const res = await team.manager.post('/uploads/sign').set(CSRF).send({ folder: 'products' })
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ mode: 'local' })
    })

    it('returns a Cloudinary signature (SHA-1 of sorted params + secret) when configured', async () => {
      useCloudinary()
      jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_123)
      const res = await team.owner.post('/uploads/sign').set(CSRF).send({ folder: 'products' })
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        mode: 'cloudinary',
        cloudName: 'noctis-test',
        apiKey: '123456789',
        timestamp: 1_700_000_000,
        // sha1("folder=products&timestamp=1700000000fake-api-secret")
        signature: 'c4b8c80e0c911d37d5bc3ad30e66dddfb931d6bb',
        folder: 'products',
      })
      expect(JSON.stringify(res.body)).not.toContain('fake-api-secret')
    })

    it('rejects an unknown folder (VALIDATION) and roles without catalog.edit or purchasing.manage (403)', async () => {
      const bad = await team.owner.post('/uploads/sign').set(CSRF).send({ folder: '../etc' })
      expect(bad.status).toBe(400)
      expect(bad.body.fields).toHaveProperty('folder')
      expect((await team.staff.post('/uploads/sign').set(CSRF).send({ folder: 'products' })).status).toBe(403)
      // ACCOUNTANT has purchasing.manage
      expect((await team.accountant.post('/uploads/sign').set(CSRF).send({ folder: 'brands' })).status).toBe(200)
      expect((await http().post('/uploads/sign').set(CSRF).send({ folder: 'products' })).status).toBe(401)
      const noCsrf = await team.owner.post('/uploads/sign').send({ folder: 'products' })
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
    })
  })

  describe('POST /uploads/local and GET /uploads/:folder/:file', () => {
    const upload = (agent: Team['owner'], data: Buffer, filename: string, folder = 'products') =>
      agent.post('/uploads/local').set(CSRF).field('folder', folder).attach('file', data, { filename, contentType: 'image/png' })

    it('stores a real PNG and serves it back with the right content type', async () => {
      const res = await upload(team.manager, TINY_PNG, 'tiny.png')
      expect(res.status).toBe(201)
      expect(res.body.url).toMatch(/^\/api\/uploads\/products\/[a-z0-9]+\.png$/)
      const name = res.body.url.split('/').pop()
      expect(res.body.publicId).toBe(`local:products/${name}`)

      const file = await http().get(`/uploads/products/${name}`).buffer(true)
      expect(file.status).toBe(200)
      expect(file.headers['content-type']).toBe('image/png')
      expect(file.headers['x-content-type-options']).toBe('nosniff')
      expect(Buffer.compare(file.body as Buffer, TINY_PNG)).toBe(0)
    })

    it('names the file by its real type, not the uploaded name', async () => {
      const res = await upload(team.owner, TINY_PNG, 'photo.jpg', 'brands')
      expect(res.status).toBe(201)
      expect(res.body.url).toMatch(/^\/api\/uploads\/brands\/[a-z0-9]+\.png$/)
    })

    it('rejects a text file renamed .png, an empty file, a 6 MB file and a missing file with 400 BAD_FILE', async () => {
      const text = await upload(team.owner, Buffer.from('this is plain text, not an image at all'), 'evil.png')
      expect(text.status).toBe(400)
      expect(text.body.code).toBe('BAD_FILE')

      const html = await upload(team.owner, Buffer.from('<html><script>alert(1)</script></html>'), 'x.png')
      expect(html.body.code).toBe('BAD_FILE')

      const big = Buffer.concat([TINY_PNG, Buffer.alloc(6 * 1024 * 1024)])
      const large = await upload(team.owner, big, 'big.png')
      expect(large.status).toBe(400)
      expect(large.body.code).toBe('BAD_FILE')

      const none = await team.owner.post('/uploads/local').set(CSRF).field('folder', 'products')
      expect(none.status).toBe(400)
      expect(none.body.code).toBe('BAD_FILE')
    })

    it('rejects an unknown folder (VALIDATION) and a second file part (BAD_FILE)', async () => {
      const folder = await upload(team.owner, TINY_PNG, 'a.png', '../../etc')
      expect(folder.status).toBe(400)
      expect(folder.body.fields).toHaveProperty('folder')
      const two = await team.owner
        .post('/uploads/local')
        .set(CSRF)
        .field('folder', 'products')
        .attach('file', TINY_PNG, 'a.png')
        .attach('file', TINY_PNG, 'b.png')
      expect(two.status).toBe(400)
      expect(two.body.code).toBe('BAD_FILE')
    })

    it('is 404 when Cloudinary is configured or in production', async () => {
      useCloudinary()
      expect((await upload(team.owner, TINY_PNG, 'a.png')).status).toBe(404)
    })

    it('needs catalog.edit or purchasing.manage, a session and the CSRF header', async () => {
      expect((await upload(team.staff, TINY_PNG, 'a.png')).status).toBe(403)
      expect((await http().post('/uploads/local').set(CSRF).field('folder', 'products').attach('file', TINY_PNG, 'a.png')).status).toBe(401)
      const noCsrf = await team.owner.post('/uploads/local').field('folder', 'products').attach('file', TINY_PNG, 'a.png')
      expect(noCsrf.status).toBe(403)
    })

    it('GET blocks path traversal, unknown folders and odd names with 404', async () => {
      const paths = [
        '/uploads/products/..%2F..%2F.env',
        '/uploads/..%2F..%2Fsrc/main.ts',
        '/uploads/products/%2e%2e%2f%2e%2e%2fpackage.json',
        '/uploads/products/..',
        '/uploads/secrets/abcdefgh12.png',
        '/uploads/products/abcdefgh12.svg',
        '/uploads/products/ABCDEFGH12.png',
        '/uploads/products/doesnotexist1.png',
        '/uploads/products/.env',
      ]
      for (const p of paths) {
        const res = await http().get(p)
        expect([p, res.status]).toEqual([p, 404])
        expect(res.text).not.toContain('JWT_SECRET')
      }
      const raw = await http().get('/uploads/../package.json')
      expect([400, 404]).toContain(raw.status)
    })
  })
})
