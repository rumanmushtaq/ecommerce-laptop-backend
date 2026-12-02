import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, createProduct, makeCatalog, makeTeam, productBody, resetCatalog, resetDb, startApp } from './helpers'
import type { CatalogFixture, Team } from './helpers'

describe('catalog: categories, subcategories, attributes, brands', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  let c: CatalogFixture
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    await resetCatalog(db)
    team = await makeTeam(app, db)
    c = await makeCatalog(db)
  })
  afterAll(async () => {
    await app.close()
  })

  describe('categories', () => {
    it('lists CategoryNodes sorted by sortOrder then name, with subcategories and product counts', async () => {
      await createProduct(team.owner, productBody(c))
      const res = await team.staff.get('/catalog/categories')
      expect(res.status).toBe(200)
      expect(res.body.items.map((n: { slug: string }) => n.slug)).toEqual(['laptops', 'monitors'])
      const laptops = res.body.items[0]
      expect(Object.keys(laptops).sort()).toEqual(
        ['active', 'description', 'id', 'image', 'name', 'productCount', 'slug', 'sortOrder', 'subcategories'].sort(),
      )
      expect(laptops).toMatchObject({ productCount: 1, image: null, description: null, active: true })
      expect(laptops.subcategories.map((s: { slug: string; productCount: number }) => [s.slug, s.productCount])).toEqual([
        ['gaming', 1],
        ['business', 0],
      ])
    })

    it('creates with a derived slug, then -2 on a clash; an explicit clashing slug is SLUG_TAKEN', async () => {
      const a = await team.manager
        .post('/catalog/categories')
        .set(CSRF)
        .send({ name: 'Creative Pro', description: 'For makers', image: { url: 'https://res.cloudinary.com/x/a.png', publicId: 'categories/a' } })
      expect(a.status).toBe(201)
      expect(a.body).toMatchObject({
        name: 'Creative Pro',
        slug: 'creative-pro',
        description: 'For makers',
        image: { url: 'https://res.cloudinary.com/x/a.png', publicId: 'categories/a' },
        sortOrder: 0,
        active: true,
        productCount: 0,
        subcategories: [],
      })
      const b = await team.manager.post('/catalog/categories').set(CSRF).send({ name: 'Creative  PRO' })
      expect(b.status).toBe(201)
      expect(b.body.slug).toBe('creative-pro-2')

      const clash = await team.manager.post('/catalog/categories').set(CSRF).send({ name: 'Whatever', slug: 'creative-pro' })
      expect(clash.status).toBe(409)
      expect(clash.body).toMatchObject({ code: 'SLUG_TAKEN', fields: { slug: expect.any(String) } })

      const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'category.create', entityId: a.body.id } })
      expect(audit).toMatchObject({ entity: 'Category', userId: team.ids.manager })
    })

    it('derives a fallback slug from a name with no Latin letters', async () => {
      const res = await team.owner.post('/catalog/categories').set(CSRF).send({ name: 'لیپ ٹاپ' })
      expect(res.status).toBe(201)
      expect(res.body.slug).toMatch(/^category(-\d+)?$/)
    })

    it('PATCH changes only the fields sent (sortOrder/active are not reset) and can clear description and image', async () => {
      const created = await team.owner
        .post('/catalog/categories')
        .set(CSRF)
        .send({ name: 'Tablets', description: 'Slates', sortOrder: 7, active: false, image: { url: '/api/uploads/categories/x.png' } })
      const id = created.body.id
      const renamed = await team.owner.patch(`/catalog/categories/${id}`).set(CSRF).send({ name: 'Tablets & iPads' })
      expect(renamed.status).toBe(200)
      expect(renamed.body).toMatchObject({ name: 'Tablets & iPads', slug: 'tablets', sortOrder: 7, active: false, description: 'Slates' })
      expect(renamed.body.image).toEqual({ url: '/api/uploads/categories/x.png', publicId: null })

      const cleared = await team.owner.patch(`/catalog/categories/${id}`).set(CSRF).send({ description: '', image: null })
      expect(cleared.body).toMatchObject({ description: null, image: null, name: 'Tablets & iPads' })

      const slugClash = await team.owner.patch(`/catalog/categories/${id}`).set(CSRF).send({ slug: 'laptops' })
      expect(slugClash.status).toBe(409)
      expect(slugClash.body.code).toBe('SLUG_TAKEN')
      const sameSlug = await team.owner.patch(`/catalog/categories/${id}`).set(CSRF).send({ slug: 'tablets' })
      expect(sameSlug.status).toBe(200)

      expect(await db.auditLog.count({ where: { action: 'category.update', entityId: id } })).toBe(3)
    })

    it('404 for unknown ids; 409 IN_USE when deleting a category that has subcategories; 204 otherwise', async () => {
      expect((await team.owner.patch('/catalog/categories/nope').set(CSRF).send({ name: 'Xx' })).status).toBe(404)
      expect((await team.owner.delete('/catalog/categories/nope').set(CSRF)).status).toBe(404)

      const inUse = await team.owner.delete(`/catalog/categories/${c.laptops}`).set(CSRF)
      expect(inUse.status).toBe(409)
      expect(inUse.body.code).toBe('IN_USE')

      const empty = await team.owner.post('/catalog/categories').set(CSRF).send({ name: 'Empty One' })
      const del = await team.owner.delete(`/catalog/categories/${empty.body.id}`).set(CSRF)
      expect(del.status).toBe(204)
      expect(await db.category.findUnique({ where: { id: empty.body.id } })).toBeNull()
      expect(await db.auditLog.count({ where: { action: 'category.delete', entityId: empty.body.id } })).toBe(1)
    })

    it('rejects bad input with VALIDATION (short / overlong name, bad slug, overlong description)', async () => {
      const cases = [
        [{ name: 'X' }, 'name'],
        [{ name: 'x'.repeat(81) }, 'name'],
        [{ name: 'Good name', slug: 'Bad Slug!' }, 'slug'],
        [{ name: 'Good name', description: 'd'.repeat(501) }, 'description'],
        [{ name: 'Good name', sortOrder: -1 }, 'sortOrder'],
        [{ name: 'Good name', image: { url: 'u'.repeat(501) } }, 'image.url'],
      ] as const
      for (const [body, field] of cases) {
        const res = await team.owner.post('/catalog/categories').set(CSRF).send(body)
        expect(res.status).toBe(400)
        expect(res.body.code).toBe('VALIDATION')
        expect(res.body.fields).toHaveProperty([field])
      }
    })
  })

  describe('subcategories', () => {
    it('creates under a category and returns the refreshed parent; slugs are unique per category only', async () => {
      const res = await team.manager.post('/catalog/subcategories').set(CSRF).send({ categoryId: c.monitors, name: 'Gaming' })
      expect(res.status).toBe(201)
      expect(res.body.id).toBe(c.monitors)
      const sub = res.body.subcategories.find((s: { name: string }) => s.name === 'Gaming')
      // "gaming" exists under Laptops, but not under Monitors
      expect(sub).toMatchObject({ slug: 'gaming', productCount: 0, active: true, image: null })

      const derived = await team.manager.post('/catalog/subcategories').set(CSRF).send({ categoryId: c.monitors, name: 'Gaming' })
      expect(derived.status).toBe(201)
      expect(derived.body.subcategories.map((s: { slug: string }) => s.slug)).toContain('gaming-2')

      const clash = await team.manager.post('/catalog/subcategories').set(CSRF).send({ categoryId: c.laptops, name: 'Other', slug: 'gaming' })
      expect(clash.status).toBe(409)
      expect(clash.body.code).toBe('SLUG_TAKEN')
    })

    it('unknown category → VALIDATION on categoryId', async () => {
      const res = await team.manager.post('/catalog/subcategories').set(CSRF).send({ categoryId: 'missing', name: 'Orphan' })
      expect(res.status).toBe(400)
      expect(res.body.fields).toHaveProperty('categoryId')
    })

    it('PATCH returns the parent; 404 for unknown; DELETE → 409 IN_USE with products, 204 when empty', async () => {
      const patched = await team.owner.patch(`/catalog/subcategories/${c.business}`).set(CSRF).send({ name: 'Business & Office', sortOrder: 5 })
      expect(patched.status).toBe(200)
      expect(patched.body.id).toBe(c.laptops)
      expect(patched.body.subcategories.find((s: { id: string }) => s.id === c.business)).toMatchObject({
        name: 'Business & Office',
        slug: 'business',
        sortOrder: 5,
        active: true,
      })
      expect((await team.owner.patch('/catalog/subcategories/missing').set(CSRF).send({ name: 'Xx' })).status).toBe(404)

      const inUse = await team.owner.delete(`/catalog/subcategories/${c.gaming}`).set(CSRF)
      expect(inUse.status).toBe(409)
      expect(inUse.body.code).toBe('IN_USE')

      const node = await team.owner.post('/catalog/subcategories').set(CSRF).send({ categoryId: c.monitors, name: 'Spare Sub' })
      const spare = node.body.subcategories.find((s: { name: string }) => s.name === 'Spare Sub')
      expect((await team.owner.delete(`/catalog/subcategories/${spare.id}`).set(CSRF)).status).toBe(204)
      expect(await db.auditLog.count({ where: { action: 'subcategory.delete', entityId: spare.id } })).toBe(1)
    })
  })

  describe('attributes', () => {
    it('lists a category’s attributes in order with usedBy; 404 for an unknown category', async () => {
      await createProduct(team.owner, productBody(c, { attributes: [{ attributeId: c.attr.ram, value: '32GB' }] }))
      const res = await team.staff.get(`/catalog/categories/${c.laptops}/attributes`)
      expect(res.status).toBe(200)
      expect(res.body.items.map((a: { key: string }) => a.key)).toEqual(['ram', 'screen', 'backlit', 'cpu'])
      expect(res.body.items[0]).toEqual({
        id: c.attr.ram,
        categoryId: c.laptops,
        name: 'Memory',
        key: 'ram',
        type: 'SELECT',
        unit: 'GB',
        options: ['16GB', '32GB', '64GB'],
        filterable: true,
        sortOrder: 0,
        usedBy: 1,
      })
      expect((await team.staff.get('/catalog/categories/missing/attributes')).status).toBe(404)
    })

    it('creates attributes; KEY_TAKEN within a category; SELECT needs options; options dropped for other types', async () => {
      const res = await team.manager
        .post('/catalog/attributes')
        .set(CSRF)
        .send({ categoryId: c.laptops, name: 'Refresh rate', key: 'refresh', type: 'SELECT', unit: 'Hz', options: ['144', '240', '144'] })
      expect(res.status).toBe(201)
      expect(res.body).toMatchObject({ key: 'refresh', options: ['144', '240'], usedBy: 0, unit: 'Hz' })

      const dup = await team.manager.post('/catalog/attributes').set(CSRF).send({ categoryId: c.laptops, name: 'RAM again', key: 'ram', type: 'TEXT' })
      expect(dup.status).toBe(409)
      expect(dup.body).toMatchObject({ code: 'KEY_TAKEN', fields: { key: expect.any(String) } })

      // Same key in another category is fine
      const other = await team.manager.post('/catalog/attributes').set(CSRF).send({ categoryId: c.monitors, name: 'RAM', key: 'ram', type: 'TEXT', options: ['x'] })
      expect(other.status).toBe(201)
      expect(other.body.options).toEqual([])

      const noOptions = await team.manager.post('/catalog/attributes').set(CSRF).send({ categoryId: c.laptops, name: 'Colour', key: 'colour', type: 'SELECT' })
      expect(noOptions.status).toBe(400)
      expect(noOptions.body.fields).toHaveProperty('options')

      const badKey = await team.manager.post('/catalog/attributes').set(CSRF).send({ categoryId: c.laptops, name: 'Bad', key: '1Bad-Key', type: 'TEXT' })
      expect(badKey.status).toBe(400)
      expect(badKey.body.fields).toHaveProperty('key')
    })

    it('PATCH: OPTION_IN_USE when removing an option a product uses; adding/renaming unused ones is fine; unit can be cleared', async () => {
      const blocked = await team.owner.patch(`/catalog/attributes/${c.attr.ram}`).set(CSRF).send({ options: ['16GB', '64GB'] })
      expect(blocked.status).toBe(409)
      expect(blocked.body).toMatchObject({ code: 'OPTION_IN_USE', fields: { options: expect.stringContaining('32GB') } })

      const ok = await team.owner.patch(`/catalog/attributes/${c.attr.ram}`).set(CSRF).send({ options: ['16GB', '32GB', '128GB'], unit: '' })
      expect(ok.status).toBe(200)
      expect(ok.body).toMatchObject({ options: ['16GB', '32GB', '128GB'], unit: null, key: 'ram', type: 'SELECT' })

      const empty = await team.owner.patch(`/catalog/attributes/${c.attr.ram}`).set(CSRF).send({ options: [] })
      expect(empty.status).toBe(400)
      expect((await team.owner.patch('/catalog/attributes/missing').set(CSRF).send({ name: 'X' })).status).toBe(404)
    })

    it('DELETE removes the attribute and its product values', async () => {
      const attr = await team.owner.post('/catalog/attributes').set(CSRF).send({ categoryId: c.laptops, name: 'Weight', key: 'weight', type: 'NUMBER' })
      await createProduct(team.owner, productBody(c, { attributes: [{ attributeId: attr.body.id, value: '2.1' }] }))
      expect(await db.productAttributeValue.count({ where: { attributeId: attr.body.id } })).toBe(1)
      const res = await team.owner.delete(`/catalog/attributes/${attr.body.id}`).set(CSRF)
      expect(res.status).toBe(204)
      expect(await db.productAttributeValue.count({ where: { attributeId: attr.body.id } })).toBe(0)
      expect(await db.auditLog.count({ where: { action: 'attribute.delete', entityId: attr.body.id } })).toBe(1)
    })
  })

  describe('brands', () => {
    it('lists brands by name with product counts', async () => {
      const res = await team.accountant.get('/catalog/brands')
      expect(res.status).toBe(200)
      const asus = res.body.items.find((b: { id: string }) => b.id === c.asus)
      expect(asus).toEqual({ id: c.asus, name: 'Asus', slug: 'asus', logo: null, productCount: expect.any(Number) })
      expect(asus.productCount).toBeGreaterThan(0)
    })

    it('creates with logo and derived slug; NAME_TAKEN ignores case; SLUG_TAKEN for an explicit clash', async () => {
      const res = await team.manager
        .post('/catalog/brands')
        .set(CSRF)
        .send({ name: 'Lenovo Legion', logo: { url: 'https://res.cloudinary.com/x/l.png', publicId: 'brands/l' } })
      expect(res.status).toBe(201)
      expect(res.body).toEqual({
        id: expect.any(String),
        name: 'Lenovo Legion',
        slug: 'lenovo-legion',
        logo: { url: 'https://res.cloudinary.com/x/l.png', publicId: 'brands/l' },
        productCount: 0,
      })
      const name = await team.manager.post('/catalog/brands').set(CSRF).send({ name: 'ASUS' })
      expect(name.status).toBe(409)
      expect(name.body).toMatchObject({ code: 'NAME_TAKEN', fields: { name: expect.any(String) } })
      const slug = await team.manager.post('/catalog/brands').set(CSRF).send({ name: 'Another', slug: 'dell' })
      expect(slug.status).toBe(409)
      expect(slug.body.code).toBe('SLUG_TAKEN')
      const derived = await team.manager.post('/catalog/brands').set(CSRF).send({ name: 'Dell!' })
      expect(derived.status).toBe(201)
      expect(derived.body.slug).toBe('dell-2')
    })

    it('PATCH renames, removes the logo, rejects another brand’s name; DELETE → IN_USE with products, 204 without', async () => {
      const created = await team.owner.post('/catalog/brands').set(CSRF).send({ name: 'Acer', logo: { url: '/api/uploads/brands/a.png' } })
      const id = created.body.id
      const patched = await team.owner.patch(`/catalog/brands/${id}`).set(CSRF).send({ name: 'Acer Predator', logo: null })
      expect(patched.status).toBe(200)
      expect(patched.body).toMatchObject({ name: 'Acer Predator', slug: 'acer', logo: null })
      const taken = await team.owner.patch(`/catalog/brands/${id}`).set(CSRF).send({ name: 'dell' })
      expect(taken.status).toBe(409)
      expect(taken.body.code).toBe('NAME_TAKEN')
      const caseOnly = await team.owner.patch(`/catalog/brands/${id}`).set(CSRF).send({ name: 'ACER PREDATOR' })
      expect(caseOnly.status).toBe(200)

      const inUse = await team.owner.delete(`/catalog/brands/${c.asus}`).set(CSRF)
      expect(inUse.status).toBe(409)
      expect(inUse.body.code).toBe('IN_USE')
      expect((await team.owner.delete(`/catalog/brands/${id}`).set(CSRF)).status).toBe(204)
      expect((await team.owner.delete(`/catalog/brands/${id}`).set(CSRF)).status).toBe(404)
    })
  })

  describe('permissions and security', () => {
    it('every role can read; STAFF and ACCOUNTANT cannot write (403); signed-out is 401', async () => {
      for (const agent of [team.owner, team.manager, team.accountant, team.staff]) {
        expect((await agent.get('/catalog/categories')).status).toBe(200)
        expect((await agent.get('/catalog/brands')).status).toBe(200)
      }
      for (const agent of [team.staff, team.accountant]) {
        const writes = [
          agent.post('/catalog/categories').set(CSRF).send({ name: 'Nope nope' }),
          agent.patch(`/catalog/categories/${c.laptops}`).set(CSRF).send({ name: 'Nope nope' }),
          agent.delete(`/catalog/subcategories/${c.business}`).set(CSRF),
          agent.post('/catalog/attributes').set(CSRF).send({ categoryId: c.laptops, name: 'X', key: 'x', type: 'TEXT' }),
          agent.post('/catalog/brands').set(CSRF).send({ name: 'Nope' }),
          agent.delete(`/catalog/brands/${c.dell}`).set(CSRF),
        ]
        for (const res of await Promise.all(writes)) {
          expect(res.status).toBe(403)
          expect(res.body.code).toBe('FORBIDDEN')
        }
      }
      expect((await http().get('/catalog/categories')).status).toBe(401)
      expect((await http().post('/catalog/brands').set(CSRF).send({ name: 'Anon' })).status).toBe(401)
    })

    it('writes without the CSRF header are 403 CSRF, even for the owner', async () => {
      const res = await team.owner.post('/catalog/brands').send({ name: 'No Csrf' })
      expect(res.status).toBe(403)
      expect(res.body.code).toBe('CSRF')
      expect((await team.owner.delete(`/catalog/brands/${c.dell}`)).status).toBe(403)
      expect(await db.brand.count({ where: { name: 'No Csrf' } })).toBe(0)
    })
  })
})
