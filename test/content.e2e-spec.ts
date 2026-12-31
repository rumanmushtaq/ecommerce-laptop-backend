import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { CONTENT_DEFAULTS, CONTENT_KEYS } from '../src/shared'
import type { SiteContentEntry, SiteContentMap } from '../src/shared'
import { config } from '../src/config'
import type { PrismaService } from '../src/prisma/prisma.service'
import { STORE_CACHE_CONTROL } from '../src/store/store.controller'
import { CSRF, makeTeam, resetDb, startApp } from './helpers'
import type { Team } from './helpers'

const HERO = { badge: 'Winter drop — RTX 50 laptops are here', subtitle: 'Fresh stock of gaming and creator laptops, tested and delivered in 48 hours.' }

describe('Site content', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  const http = () => request(app.getHttpServer())
  const saved = { ...config }

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    team = await makeTeam(app, db)
  })
  beforeEach(async () => {
    await db.$executeRawUnsafe('TRUNCATE TABLE "SiteContent"')
    await db.auditLog.deleteMany()
  })
  afterEach(() => {
    Object.assign(config, saved)
    jest.restoreAllMocks()
  })
  afterAll(async () => {
    await app.close()
  })

  describe('GET /store/content (public)', () => {
    it('answers every block with its default when nothing is stored, cacheable like the other store GETs', async () => {
      const res = await http().get('/store/content')
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe(STORE_CACHE_CONTROL)
      expect(res.body).toEqual(CONTENT_DEFAULTS)
      expect(Object.keys(res.body)).toEqual(CONTENT_KEYS)
    })

    it('uses stored values, and the default for a row that is broken or in an old shape', async () => {
      await db.siteContent.createMany({
        data: [
          { key: 'hero', value: HERO },
          { key: 'testimonials', value: { items: [] } }, // fails min(1)
          { key: 'announcement', value: { text: 'Old shape', active: true } },
          { key: 'shipping', value: 'not even an object' },
          { key: 'legacyKey', value: { anything: true } },
        ],
      })
      const body = (await http().get('/store/content')).body as SiteContentMap
      expect(body).toEqual({ ...CONTENT_DEFAULTS, hero: HERO })
      expect(body).not.toHaveProperty('legacyKey')
    })
  })

  describe('GET /content', () => {
    it('lists every block in CONTENT_KEYS order with updatedAt null for defaults and broken rows', async () => {
      await db.siteContent.create({ data: { key: 'hero', value: HERO } })
      await db.siteContent.create({ data: { key: 'dealOfWeek', value: { enabled: 'yes' } } })
      const res = await team.manager.get('/content')
      expect(res.status).toBe(200)
      const items = res.body.items as SiteContentEntry[]
      expect(items.map((i) => i.key)).toEqual(CONTENT_KEYS)
      expect(items.find((i) => i.key === 'hero')).toEqual({ key: 'hero', value: HERO, updatedAt: expect.any(String) })
      expect(items.find((i) => i.key === 'dealOfWeek')).toEqual({ key: 'dealOfWeek', value: CONTENT_DEFAULTS.dealOfWeek, updatedAt: null })
      expect(items.find((i) => i.key === 'shipping')).toEqual({ key: 'shipping', value: CONTENT_DEFAULTS.shipping, updatedAt: null })
    })
  })

  describe('PUT /content/:key', () => {
    it('saves a valid block (trimmed by its schema), audits it, and the public read follows', async () => {
      const res = await team.owner.put('/content/hero').set(CSRF).send({ badge: `  ${HERO.badge} `, subtitle: HERO.subtitle, extra: 'dropped' })
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ key: 'hero', value: HERO, updatedAt: expect.any(String) })
      expect((await db.siteContent.findUniqueOrThrow({ where: { key: 'hero' } })).value).toEqual(HERO)
      expect((await http().get('/store/content')).body.hero).toEqual(HERO)
      expect(await db.auditLog.findFirst({ where: { action: 'content.update', entityId: 'hero' } })).toMatchObject({ userId: team.ids.owner, entity: 'SiteContent', data: HERO })
    })

    it('overwrites an earlier value and a broken row', async () => {
      await db.siteContent.create({ data: { key: 'dealOfWeek', value: { broken: true } } })
      const v1 = { enabled: true, endsAt: '2026-12-31T18:59:00.000Z', percentOff: 15 }
      expect((await team.manager.put('/content/dealOfWeek').set(CSRF).send(v1)).body.value).toEqual(v1)
      const v2 = { enabled: false, endsAt: null, percentOff: 5 }
      expect((await team.manager.put('/content/dealOfWeek').set(CSRF).send(v2)).body.value).toEqual(v2)
      expect((await http().get('/store/content')).body.dealOfWeek).toEqual(v2)
      expect(await db.siteContent.count()).toBe(1)
    })

    it('announcement bar: colour, speed and link-free messages are kept; bars saved before those settings still work', async () => {
      const bar = {
        enabled: true,
        color: '#1d4ed8',
        speed: 'fast',
        messages: [
          { text: '100% genuine products', target: '' },
          { text: 'Call us', target: 'tel:+923001234567' },
        ],
      }
      expect((await team.owner.put('/content/announcement').set(CSRF).send(bar)).body.value).toEqual(bar)
      expect((await http().get('/store/content')).body.announcement).toEqual(bar)

      const old = { enabled: true, messages: [{ text: 'Saved last month', target: 'offers' }] }
      await db.siteContent.update({ where: { key: 'announcement' }, data: { value: old } })
      expect((await http().get('/store/content')).body.announcement).toEqual({ ...old, color: '#f9d648', speed: 'normal' })

      const bad = await team.owner.put('/content/announcement').set(CSRF).send({ ...bar, color: 'yellow' })
      expect(bad.status).toBe(400)
      expect(bad.body.fields).toHaveProperty('color')
    })

    it('answers 400 VALIDATION with field paths for a bad body, and stores nothing', async () => {
      const res = await team.owner
        .put('/content/announcement')
        .set(CSRF)
        .send({ enabled: true, messages: [{ text: '', target: 'not a target!' }] })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('VALIDATION')
      expect(Object.keys(res.body.fields).sort()).toEqual(['messages.0.target', 'messages.0.text'])
      const tooMany = await team.owner.put('/content/testimonials').set(CSRF).send({ items: [] })
      expect(tooMany.body.fields).toHaveProperty('items')
      const negative = await team.owner.put('/content/shipping').set(CSRF).send({ flatFee: -1, freeOver: 0 })
      expect(negative.body.fields).toHaveProperty('flatFee')
      expect((await team.owner.put('/content/hero').set(CSRF).send([HERO])).status).toBe(400)
      expect(await db.siteContent.count()).toBe(0)
    })

    it('answers 404 NOT_FOUND for an unknown key (prototype names too)', async () => {
      for (const key of ['footer', 'constructor', '__proto__', 'toString']) {
        const res = await team.owner.put(`/content/${key}`).set(CSRF).send(HERO)
        expect(res.status).toBe(404)
        expect(res.body.code).toBe('NOT_FOUND')
      }
      expect((await team.owner.delete('/content/footer').set(CSRF)).status).toBe(404)
    })

    it('calls the website revalidate hook when configured, with the secret header', async () => {
      Object.assign(config, { WEB_REVALIDATE_URL: 'https://noctis-web.test/api/revalidate', REVALIDATE_SECRET: 'revalidate-test-secret' })
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
      expect((await team.owner.put('/content/hero').set(CSRF).send(HERO)).status).toBe(200)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      const [url, init] = fetchSpy.mock.calls[0]
      expect(url).toBe('https://noctis-web.test/api/revalidate')
      expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ tag: 'store' }), headers: { 'content-type': 'application/json', 'x-revalidate-secret': 'revalidate-test-secret' } })
      // A reset revalidates too
      await team.owner.delete('/content/hero').set(CSRF)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    })

    it('saves even when the website hook fails or answers an error', async () => {
      Object.assign(config, { WEB_REVALIDATE_URL: 'https://noctis-web.test/api/revalidate', REVALIDATE_SECRET: 'revalidate-test-secret' })
      jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValueOnce(new Response(null, { status: 500 }))
      expect((await team.owner.put('/content/hero').set(CSRF).send(HERO)).status).toBe(200)
      expect((await team.owner.put('/content/shipping').set(CSRF).send({ flatFee: 0, freeOver: 0 })).status).toBe(200)
      expect(await db.siteContent.count()).toBe(2)
    })

    it('does not call any hook without both settings', async () => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch')
      Object.assign(config, { WEB_REVALIDATE_URL: 'https://noctis-web.test/api/revalidate', REVALIDATE_SECRET: undefined })
      await team.owner.put('/content/hero').set(CSRF).send(HERO)
      Object.assign(config, { WEB_REVALIDATE_URL: undefined, REVALIDATE_SECRET: 'revalidate-test-secret' })
      await team.owner.put('/content/hero').set(CSRF).send(HERO)
      expect(fetchSpy).not.toHaveBeenCalled()
    })
  })

  describe('DELETE /content/:key', () => {
    it('removes the row and answers the default; resetting a default is harmless', async () => {
      await team.owner.put('/content/hero').set(CSRF).send(HERO)
      const res = await team.manager.delete('/content/hero').set(CSRF)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ key: 'hero', value: CONTENT_DEFAULTS.hero, updatedAt: null })
      expect(await db.siteContent.count()).toBe(0)
      expect((await http().get('/store/content')).body.hero).toEqual(CONTENT_DEFAULTS.hero)
      expect(await db.auditLog.count({ where: { action: 'content.reset', entityId: 'hero' } })).toBe(1)
      const again = await team.manager.delete('/content/hero').set(CSRF)
      expect(again.status).toBe(200)
      expect(again.body.updatedAt).toBeNull()
    })
  })

  it('is for content.edit (OWNER, MANAGER): ACCOUNTANT and STAFF get 403, signed-out 401, writes need CSRF', async () => {
    for (const role of ['accountant', 'staff'] as const) {
      expect((await team[role].get('/content')).status).toBe(403)
      expect((await team[role].put('/content/hero').set(CSRF).send(HERO)).status).toBe(403)
      expect((await team[role].delete('/content/hero').set(CSRF)).status).toBe(403)
    }
    expect((await http().get('/content')).status).toBe(401)
    expect((await http().put('/content/hero').set(CSRF).send(HERO)).status).toBe(401)
    const noCsrf = await team.owner.put('/content/hero').send(HERO)
    expect(noCsrf.status).toBe(403)
    expect(noCsrf.body.code).toBe('CSRF')
    expect(await db.siteContent.count()).toBe(0)
  })

  describe('slider', () => {
    const slide = { ...CONTENT_DEFAULTS.slider.slides[0], image: { url: 'https://res.cloudinary.com/demo/image/upload/v1/slides/a.jpg', publicId: 'slides/a' }, phoneImage: null }
    const put = (slides: unknown[], over = {}) => team.manager.put('/content/slider').set(CSRF).send({ enabled: true, seconds: 5, slides, ...over })

    it('saves slides in order and the website gets them', async () => {
      const picture = { ...slide, visible: false, label: '', title: '', accent: '', text: '', button: '', target: '/shop', button2: '', target2: '' }
      const res = await put([picture, slide])
      expect(res.status).toBe(200)
      expect((await http().get('/store/content')).body.slider).toEqual({ enabled: true, seconds: 5, slides: [picture, slide] })
    })

    it('points at the field that is wrong', async () => {
      for (const [bad, field] of [
        [{ image: null }, 'slides.1.image'],
        [{ image: { url: 'javascript:alert(1)' } }, 'slides.1.image.url'],
        [{ button: 'Shop', target: '' }, 'slides.1.target'],
        [{ button2: 'More', target2: 'https://evil.example' }, 'slides.1.target2'],
        [{ title: 'x'.repeat(41) }, 'slides.1.title'],
      ] as const) {
        const res = await put([slide, { ...slide, ...bad }])
        expect(res.status).toBe(400)
        expect(Object.keys(res.body.fields)).toEqual([field])
      }
      expect((await put([])).status).toBe(400)
      expect((await put(Array(9).fill(slide))).status).toBe(400)
      expect((await put([slide], { seconds: 2 })).status).toBe(400)
    })

    it('lets content editors upload slide pictures, and nobody else', async () => {
      for (const [who, status] of [['owner', 200], ['manager', 200], ['staff', 403], ['accountant', 403]] as const) {
        expect((await team[who].post('/uploads/sign').set(CSRF).send({ folder: 'slides' })).status).toBe(status)
      }
    })
  })
})
