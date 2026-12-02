import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, createProduct, makeCatalog, makeTeam, productBody, resetCatalog, resetDb, startApp } from './helpers'
import type { CatalogFixture, Team } from './helpers'

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const PHOTO = { url: 'https://res.cloudinary.com/demo/image/upload/v1/products/a.png', publicId: 'products/a' }

describe('products', () => {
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

  describe('POST /products', () => {
    it('creates a full product: ProductDetail with attributes, images linked by SKU, variants at stock 0', async () => {
      const res = await team.owner
        .post('/products')
        .set(CSRF)
        .send({
          subcategoryId: c.gaming,
          brandId: c.asus,
          name: '  ROG Zephyrus G16 ',
          blurb: 'Thin, light and very fast gaming laptop.',
          description: 'Long text',
          status: 'ACTIVE',
          featured: true,
          badge: 'New',
          attributes: [
            { attributeId: c.attr.ram, value: '32gb' },
            { attributeId: c.attr.screen, value: '16' },
            { attributeId: c.attr.backlit, value: 'yes' },
            { attributeId: c.attr.cpu, value: 'Intel Core Ultra 9' },
          ],
          images: [
            { ...PHOTO, alt: 'Front' },
            { url: '/api/uploads/products/b.png', publicId: 'local:products/b.png', variantSku: 'zeph-white' },
          ],
          variants: [
            { sku: 'zeph-black', name: 'Black 32GB', options: { color: 'Black', memory: '32GB', storage: '1TB' }, price: 650_000_00, compareAtPrice: 700_000_00, costPrice: 540_000_00, lowStockAt: 2 },
            { sku: 'ZEPH-WHITE', name: 'White 32GB', options: { color: 'White', memory: '', storage: '' }, price: 660_000_00, active: false },
          ],
        })
      expect(res.status).toBe(201)
      const p = res.body
      expect(p).toMatchObject({
        name: 'ROG Zephyrus G16',
        slug: 'rog-zephyrus-g16',
        blurb: 'Thin, light and very fast gaming laptop.',
        description: 'Long text',
        status: 'ACTIVE',
        featured: true,
        badge: 'New',
        rating: 0,
        reviewCount: 0,
        brand: { id: c.asus, name: 'Asus' },
        category: { id: c.laptops, name: 'Laptops' },
        subcategory: { id: c.gaming, name: 'Gaming' },
      })
      expect(p.createdAt).toMatch(ISO)
      expect(p.attributes).toEqual([
        { attributeId: c.attr.ram, key: 'ram', name: 'Memory', value: '32GB', unit: 'GB' },
        { attributeId: c.attr.screen, key: 'screen', name: 'Screen', value: '16', unit: 'inch' },
        { attributeId: c.attr.backlit, key: 'backlit', name: 'Backlit keys', value: 'true', unit: null },
        { attributeId: c.attr.cpu, key: 'cpu', name: 'Processor', value: 'Intel Core Ultra 9', unit: null },
      ])
      expect(p.images).toEqual([
        { id: expect.any(String), url: PHOTO.url, publicId: 'products/a', alt: 'Front', variantSku: null, sortOrder: 0 },
        { id: expect.any(String), url: '/api/uploads/products/b.png', publicId: 'local:products/b.png', alt: null, variantSku: 'ZEPH-WHITE', sortOrder: 1 },
      ])
      expect(p.variants).toEqual([
        { id: expect.any(String), sku: 'ZEPH-BLACK', name: 'Black 32GB', options: { color: 'Black', memory: '32GB', storage: '1TB' }, price: 650_000_00, compareAtPrice: 700_000_00, costPrice: 540_000_00, stock: 0, lowStockAt: 2, active: true },
        { id: expect.any(String), sku: 'ZEPH-WHITE', name: 'White 32GB', options: { color: 'White' }, price: 660_000_00, compareAtPrice: null, costPrice: 0, stock: 0, lowStockAt: 3, active: false },
      ])
      const values = await db.productAttributeValue.findMany({ where: { productId: p.id } })
      expect(values.find((v) => v.attributeId === c.attr.screen)?.numberValue).toBe(16)
      expect(values.find((v) => v.attributeId === c.attr.ram)?.numberValue).toBe(32)
      const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'product.create', entityId: p.id } })
      expect(audit.userId).toBe(team.ids.owner)
    })

    it('derives -2 slugs on clashes; an explicit clashing slug is 409 SLUG_TAKEN', async () => {
      const a = await createProduct(team.owner, productBody(c, { name: 'Twin Laptop' }))
      const b = await createProduct(team.owner, productBody(c, { name: 'Twin  laptop!' }))
      expect([a.slug, b.slug]).toEqual(['twin-laptop', 'twin-laptop-2'])
      const res = await team.owner.post('/products').set(CSRF).send(productBody(c, { slug: 'twin-laptop' }))
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({ code: 'SLUG_TAKEN', fields: { slug: expect.any(String) } })
    })

    it('409 SKU_TAKEN with the field path of the clashing variant (SKUs compared upper-cased)', async () => {
      await createProduct(team.owner, productBody(c, { variants: [{ sku: 'TAKEN-1', name: 'A', options: {}, price: 100 }] }))
      const res = await team.owner
        .post('/products')
        .set(CSRF)
        .send(
          productBody(c, {
            variants: [
              { sku: 'FREE-1', name: 'A', options: {}, price: 100 },
              { sku: 'taken-1', name: 'B', options: {}, price: 100 },
            ],
          }),
        )
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({ code: 'SKU_TAKEN', fields: { 'variants.1.sku': expect.any(String) } })
      expect(res.body.fields).not.toHaveProperty('variants.0.sku')
      expect(await db.variant.count({ where: { sku: 'FREE-1' } })).toBe(0)
    })

    it('duplicate SKUs in one body → VALIDATION on variants', async () => {
      const res = await team.owner
        .post('/products')
        .set(CSRF)
        .send(productBody(c, { variants: [{ sku: 'DUP-1', name: 'A', options: {}, price: 100 }, { sku: 'dup-1', name: 'B', options: {}, price: 100 }] }))
      expect(res.status).toBe(400)
      expect(res.body.fields).toHaveProperty('variants')
    })

    it('400 INVALID_ATTRIBUTE: attribute from another category, value not an option, not a number, not yes/no, listed twice', async () => {
      const res = await team.owner
        .post('/products')
        .set(CSRF)
        .send(
          productBody(c, {
            attributes: [
              { attributeId: c.attr.panel, value: 'IPS' },
              { attributeId: c.attr.ram, value: '12GB' },
              { attributeId: c.attr.screen, value: 'fifteen' },
              { attributeId: c.attr.backlit, value: 'sometimes' },
              { attributeId: 'does-not-exist', value: 'x' },
              { attributeId: c.attr.cpu, value: 'i7' },
              { attributeId: c.attr.cpu, value: 'i9' },
            ],
          }),
        )
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('INVALID_ATTRIBUTE')
      expect(Object.keys(res.body.fields).sort()).toEqual(
        ['attributes.0.value', 'attributes.1.value', 'attributes.2.value', 'attributes.3.value', 'attributes.4.value', 'attributes.6.value'].sort(),
      )
      expect(res.body.fields['attributes.1.value']).toContain('16GB')
    })

    it('publishing without a photo → VALIDATION on images; a DRAFT without photos is fine', async () => {
      const res = await team.owner.post('/products').set(CSRF).send(productBody(c, { status: 'ACTIVE', images: [] }))
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ code: 'VALIDATION', fields: { images: 'Add a photo before publishing' } })
      expect((await team.owner.post('/products').set(CSRF).send(productBody(c, { status: 'DRAFT' }))).status).toBe(201)
    })

    it('unknown subcategory / brand and a photo for a SKU not in the body → VALIDATION on those fields', async () => {
      const res = await team.owner
        .post('/products')
        .set(CSRF)
        .send(productBody(c, { subcategoryId: 'nope', brandId: 'nope', images: [{ ...PHOTO, variantSku: 'NOT-HERE' }] }))
      expect(res.status).toBe(400)
      expect(Object.keys(res.body.fields).sort()).toEqual(['brandId', 'images.0.variantSku', 'subcategoryId'])
    })

    it('overlong and malformed input → VALIDATION', async () => {
      const cases: [Record<string, unknown>, string][] = [
        [{ name: 'n'.repeat(121) }, 'name'],
        [{ blurb: 'short' }, 'blurb'],
        [{ description: 'd'.repeat(5001) }, 'description'],
        [{ badge: 'b'.repeat(31) }, 'badge'],
        [{ variants: [] }, 'variants'],
        [{ variants: [{ sku: 'BAD SKU', name: 'A', options: {}, price: 100 }] }, 'variants.0.sku'],
        [{ variants: [{ sku: 'OK-1', name: 'A', options: {}, price: 0 }] }, 'variants.0.price'],
        [{ variants: [{ sku: 'OK-1', name: 'A', options: {}, price: 100, compareAtPrice: 50 }] }, 'variants.0.compareAtPrice'],
        [{ variants: [{ sku: 'OK-1', name: 'A', options: {}, price: 10.5 }] }, 'variants.0.price'],
        [{ images: Array.from({ length: 21 }, () => PHOTO) }, 'images'],
        [{ attributes: [{ attributeId: c.attr.cpu, value: 'v'.repeat(121) }] }, 'attributes.0.value'],
      ]
      for (const [override, field] of cases) {
        const res = await team.owner.post('/products').set(CSRF).send(productBody(c, override))
        expect([res.status, res.body.code, field]).toEqual([400, 'VALIDATION', field])
        expect(res.body.fields).toHaveProperty([field])
      }
    })

    it('ignores costPrice from a MANAGER (no costs.view) and hides it in the response', async () => {
      const res = await team.manager
        .post('/products')
        .set(CSRF)
        .send(productBody(c, { variants: [{ sku: 'MGR-1', name: 'A', options: {}, price: 1000, costPrice: 900 }] }))
      expect(res.status).toBe(201)
      expect(res.body.variants[0]).not.toHaveProperty('costPrice')
      expect((await db.variant.findUniqueOrThrow({ where: { sku: 'MGR-1' } })).costPrice).toBe(0)
    })
  })

  describe('GET /products/:id and cost visibility', () => {
    let id: string
    beforeAll(async () => {
      id = (await createProduct(team.owner, productBody(c, { variants: [{ sku: 'COST-1', name: 'A', options: {}, price: 1000, costPrice: 700 }] }))).id
    })

    it('shows costPrice to OWNER and ACCOUNTANT, hides it from MANAGER and STAFF', async () => {
      for (const [agent, shown] of [
        [team.owner, true],
        [team.accountant, true],
        [team.manager, false],
        [team.staff, false],
      ] as const) {
        const res = await agent.get(`/products/${id}`)
        expect(res.status).toBe(200)
        if (shown) expect(res.body.variants[0].costPrice).toBe(700)
        else expect(res.body.variants[0]).not.toHaveProperty('costPrice')
      }
    })

    it('404 NOT_FOUND for an unknown id; 401 signed out', async () => {
      const res = await team.staff.get('/products/missing')
      expect(res.status).toBe(404)
      expect(res.body.code).toBe('NOT_FOUND')
      expect((await http().get(`/products/${id}`)).status).toBe(401)
    })
  })

  describe('PATCH /products/:id (full replace)', () => {
    it('updates fields, keeps the slug when omitted, replaces attributes/images, edits/adds/removes variants', async () => {
      const p = await createProduct(
        team.owner,
        productBody(c, {
          name: 'Patch Me',
          attributes: [{ attributeId: c.attr.ram, value: '16GB' }],
          images: [PHOTO],
          variants: [
            { sku: 'PM-A', name: 'A', options: { color: 'Red' }, price: 1000, costPrice: 600 },
            { sku: 'PM-B', name: 'B', options: {}, price: 2000 },
          ],
        }),
      )
      const [a, b] = p.variants
      const res = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(
          productBody(c, {
            name: 'Patched Name',
            subcategoryId: c.business,
            brandId: c.dell,
            status: 'ACTIVE',
            attributes: [{ attributeId: c.attr.screen, value: '14' }],
            images: [{ url: '/api/uploads/products/new.png', variantSku: 'PM-C' }],
            variants: [
              { id: b.id, sku: 'PM-B2', name: 'B renamed', options: {}, price: 2500 },
              { id: a.id, sku: 'PM-A', name: 'A', options: { color: 'Blue' }, price: 1100, active: false },
              { sku: 'PM-C', name: 'C new', options: {}, price: 3000, costPrice: 2000 },
            ],
          }),
        )
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({
        name: 'Patched Name',
        slug: 'patch-me',
        status: 'ACTIVE',
        brand: { id: c.dell },
        subcategory: { id: c.business },
      })
      expect(res.body.attributes.map((x: { key: string; value: string }) => [x.key, x.value])).toEqual([['screen', '14']])
      expect(res.body.images).toHaveLength(1)
      expect(res.body.images[0]).toMatchObject({ url: '/api/uploads/products/new.png', variantSku: 'PM-C' })
      expect(res.body.variants.map((v: { sku: string }) => v.sku)).toEqual(['PM-B2', 'PM-A', 'PM-C'])
      expect(res.body.variants[0].id).toBe(b.id)
      // costPrice omitted on an existing variant keeps the stored value
      expect(res.body.variants[1]).toMatchObject({ id: a.id, active: false, price: 1100, costPrice: 600, options: { color: 'Blue' } })
      expect(res.body.variants[2]).toMatchObject({ stock: 0, costPrice: 2000 })
      expect(await db.auditLog.count({ where: { action: 'product.update', entityId: p.id } })).toBe(1)
    })

    it('can swap SKUs between two variants in one save', async () => {
      const p = await createProduct(
        team.owner,
        productBody(c, { variants: [{ sku: 'SW-1', name: 'One', options: {}, price: 100 }, { sku: 'SW-2', name: 'Two', options: {}, price: 200 }] }),
      )
      const [one, two] = p.variants
      const res = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(productBody(c, { variants: [{ id: one.id, sku: 'SW-2', name: 'One', options: {}, price: 100 }, { id: two.id, sku: 'SW-1', name: 'Two', options: {}, price: 200 }] }))
      expect(res.status).toBe(200)
      expect(res.body.variants.map((v: { id: string; sku: string }) => [v.id, v.sku])).toEqual([
        [one.id, 'SW-2'],
        [two.id, 'SW-1'],
      ])
    })

    it('409 VARIANT_IN_USE when removing a variant with stock movements; removing an unused one works', async () => {
      const p = await createProduct(
        team.owner,
        productBody(c, { variants: [{ sku: 'USED-1', name: 'Used', options: {}, price: 100 }, { sku: 'UNUSED-1', name: 'Unused', options: {}, price: 100 }] }),
      )
      const [used, unused] = p.variants
      const adj = await team.owner.post('/inventory/adjust').set(CSRF).send({ variantId: used.id, quantity: 2, note: 'Found in store' })
      expect(adj.status).toBe(201)

      const blocked = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(productBody(c, { variants: [{ id: unused.id, sku: 'UNUSED-1', name: 'Unused', options: {}, price: 100 }] }))
      expect(blocked.status).toBe(409)
      expect(blocked.body).toMatchObject({ code: 'VARIANT_IN_USE', fields: { variants: expect.stringContaining('USED-1') } })
      expect(await db.variant.count({ where: { productId: p.id } })).toBe(2)

      const ok = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(productBody(c, { variants: [{ id: used.id, sku: 'USED-1', name: 'Used', options: {}, price: 100, active: false }] }))
      expect(ok.status).toBe(200)
      expect(ok.body.variants).toHaveLength(1)
      // Stock is never changed by a product save
      expect(ok.body.variants[0]).toMatchObject({ stock: 2, active: false })
    })

    it('a variant id from another product → VALIDATION; SKU of another product → SKU_TAKEN; unknown product → 404', async () => {
      const other = await createProduct(team.owner, productBody(c, { variants: [{ sku: 'OTHER-1', name: 'O', options: {}, price: 100 }] }))
      const p = await createProduct(team.owner, productBody(c))
      const foreign = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(productBody(c, { variants: [{ id: other.variants[0].id, sku: 'X-1', name: 'X', options: {}, price: 100 }] }))
      expect(foreign.status).toBe(400)
      expect(foreign.body.fields).toHaveProperty(['variants.0.id'])

      const taken = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(productBody(c, { variants: [{ id: p.variants[0].id, sku: 'OTHER-1', name: 'X', options: {}, price: 100 }] }))
      expect(taken.status).toBe(409)
      expect(taken.body).toMatchObject({ code: 'SKU_TAKEN', fields: { 'variants.0.sku': expect.any(String) } })

      expect((await team.owner.patch('/products/missing').set(CSRF).send(productBody(c))).status).toBe(404)
    })

    it('moving to a category whose attributes differ → INVALID_ATTRIBUTE', async () => {
      const p = await createProduct(team.owner, productBody(c, { attributes: [{ attributeId: c.attr.ram, value: '16GB' }] }))
      const res = await team.owner
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(productBody(c, { subcategoryId: c.monitorSub, attributes: [{ attributeId: c.attr.ram, value: '16GB' }], variants: [{ id: p.variants[0].id, sku: p.variants[0].sku, name: 'A', options: {}, price: 100 }] }))
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ code: 'INVALID_ATTRIBUTE', fields: { 'attributes.0.value': expect.any(String) } })
    })

    it('a MANAGER’s costPrice is ignored on existing and new variants', async () => {
      const p = await createProduct(team.owner, productBody(c, { variants: [{ sku: 'MC-1', name: 'A', options: {}, price: 1000, costPrice: 800 }] }))
      const res = await team.manager
        .patch(`/products/${p.id}`)
        .set(CSRF)
        .send(
          productBody(c, {
            variants: [
              { id: p.variants[0].id, sku: 'MC-1', name: 'A', options: {}, price: 1000, costPrice: 1 },
              { sku: 'MC-2', name: 'B', options: {}, price: 1000, costPrice: 1 },
            ],
          }),
        )
      expect(res.status).toBe(200)
      expect(res.body.variants[0]).not.toHaveProperty('costPrice')
      expect((await db.variant.findUniqueOrThrow({ where: { sku: 'MC-1' } })).costPrice).toBe(800)
      expect((await db.variant.findUniqueOrThrow({ where: { sku: 'MC-2' } })).costPrice).toBe(0)
    })
  })

  describe('DELETE /products/:id', () => {
    it('archives instead of deleting: the row, variants and history stay; repeat is a no-op; 404 for unknown', async () => {
      const p = await createProduct(team.owner, productBody(c, { name: 'Archive Me' }))
      const res = await team.manager.delete(`/products/${p.id}`).set(CSRF)
      expect(res.status).toBe(204)
      const row = await db.product.findUniqueOrThrow({ where: { id: p.id } })
      expect(row.status).toBe('ARCHIVED')
      expect(await db.variant.count({ where: { productId: p.id } })).toBe(1)
      expect((await team.staff.get(`/products/${p.id}`)).body.status).toBe('ARCHIVED')
      expect((await team.manager.delete(`/products/${p.id}`).set(CSRF)).status).toBe(204)
      expect(await db.auditLog.count({ where: { action: 'product.archive', entityId: p.id } })).toBe(1)
      expect((await team.manager.delete('/products/missing').set(CSRF)).status).toBe(404)
    })
  })

  describe('GET /products (list)', () => {
    beforeAll(async () => {
      await db.$executeRawUnsafe('TRUNCATE TABLE "StockMovement", "ProductImage", "ProductAttributeValue", "Variant", "Product" CASCADE')
      const make = (name: string, extra: Record<string, unknown>) => createProduct(team.owner, productBody(c, { name, ...extra }))
      const alpha = await make('Alpha Book', {
        images: [PHOTO],
        status: 'ACTIVE',
        variants: [
          { sku: 'ALPHA-1', name: 'A1', options: {}, price: 5000, lowStockAt: 1 },
          { sku: 'ALPHA-2', name: 'A2', options: {}, price: 3000, lowStockAt: 1 },
          { sku: 'ALPHA-OFF', name: 'Off', options: {}, price: 100, active: false },
        ],
      })
      const beta = await make('Beta Station', { brandId: c.dell, variants: [{ sku: 'BETA-1', name: 'B1', options: {}, price: 9000, lowStockAt: 3 }] })
      await make('Gamma Monitor', { subcategoryId: c.monitorSub, variants: [{ sku: 'GAMMA-1', name: 'G1', options: {}, price: 1000, lowStockAt: 0 }] })
      const archived = await make('Delta Archived', { variants: [{ sku: 'DELTA-1', name: 'D1', options: {}, price: 100 }] })
      await team.owner.delete(`/products/${archived.id}`).set(CSRF)
      // Alpha: 5 + 4 active units (no low variant); Beta: 2 units with lowStockAt 3 (low)
      for (const [variantId, quantity] of [
        [alpha.variants[0].id, 5],
        [alpha.variants[1].id, 4],
        [alpha.variants[2].id, 50],
        [beta.variants[0].id, 2],
      ] as const) {
        await team.owner.post('/inventory/adjust').set(CSRF).send({ variantId, quantity, note: 'Opening count' })
      }
    })

    it('returns Page<ProductListItem> with aggregates; archived hidden unless asked for', async () => {
      const res = await team.staff.get('/products?sort=name:asc')
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ total: 3, page: 1, pageSize: 50 })
      expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Alpha Book', 'Beta Station', 'Gamma Monitor'])
      const alpha = res.body.items[0]
      expect(Object.keys(alpha).sort()).toEqual(
        ['brand', 'category', 'featured', 'id', 'image', 'lowStock', 'name', 'priceFrom', 'slug', 'status', 'stock', 'subcategory', 'updatedAt', 'variantCount'].sort(),
      )
      expect(alpha).toMatchObject({
        status: 'ACTIVE',
        brand: { id: c.asus, name: 'Asus' },
        category: { id: c.laptops, name: 'Laptops' },
        subcategory: { id: c.gaming, name: 'Gaming' },
        image: PHOTO.url,
        priceFrom: 3000,
        stock: 9,
        lowStock: false,
        variantCount: 3,
      })
      expect(alpha.updatedAt).toMatch(ISO)
      expect(res.body.items[1]).toMatchObject({ image: null, priceFrom: 9000, stock: 2, lowStock: true })

      const archived = await team.staff.get('/products?status=ARCHIVED')
      expect(archived.body.total).toBe(1)
      expect(archived.body.items[0].name).toBe('Delta Archived')
    })

    it('q matches name, brand and SKU, case-insensitively; LIKE wildcards are literal', async () => {
      const names = async (q: string) =>
        (await team.staff.get(`/products?q=${encodeURIComponent(q)}&sort=name:asc`)).body.items.map((i: { name: string }) => i.name)
      expect(await names('alpha')).toEqual(['Alpha Book'])
      expect(await names('DELL')).toEqual(['Beta Station'])
      expect(await names('gamma-1')).toEqual(['Gamma Monitor'])
      expect(await names('%')).toEqual([])
      expect(await names('_')).toEqual([])
    })

    it('filters by category, subcategory, brand, status and lowStock (true and false)', async () => {
      const count = async (qs: string) => (await team.staff.get(`/products?${qs}`)).body.total
      expect(await count(`categoryId=${c.monitors}`)).toBe(1)
      expect(await count(`subcategoryId=${c.gaming}`)).toBe(2)
      expect(await count(`brandId=${c.dell}`)).toBe(1)
      expect(await count('status=DRAFT')).toBe(2)
      expect(await count('lowStock=true')).toBe(2) // Beta (2 ≤ 3) and Gamma (0 ≤ 0)
      expect(await count('lowStock=false')).toBe(1)
    })

    it('sorts by the whitelist (name, priceFrom, stock, updatedAt); unknown sort fields fall back', async () => {
      const order = async (sort: string) => (await team.staff.get(`/products?sort=${sort}`)).body.items.map((i: { name: string }) => i.name)
      expect(await order('priceFrom:asc')).toEqual(['Gamma Monitor', 'Alpha Book', 'Beta Station'])
      expect(await order('stock:desc')).toEqual(['Alpha Book', 'Beta Station', 'Gamma Monitor'])
      expect(await order('name:desc')).toEqual(['Gamma Monitor', 'Beta Station', 'Alpha Book'])
      expect((await team.staff.get('/products?sort=password:asc')).status).toBe(200)
      expect((await team.staff.get('/products?sort=name;DROP')).status).toBe(400)
    })

    it('paginates with a real total', async () => {
      const p1 = await team.staff.get('/products?sort=name:asc&pageSize=2&page=1')
      const p2 = await team.staff.get('/products?sort=name:asc&pageSize=2&page=2')
      expect(p1.body).toMatchObject({ total: 3, page: 1, pageSize: 2 })
      expect(p1.body.items).toHaveLength(2)
      expect(p2.body.items.map((i: { name: string }) => i.name)).toEqual(['Gamma Monitor'])
      expect((await team.staff.get('/products?page=9')).body).toMatchObject({ total: 3, items: [] })
      expect((await team.staff.get('/products?pageSize=101')).status).toBe(400)
      expect((await team.staff.get(`/products?q=${'x'.repeat(101)}`)).status).toBe(400)
    })
  })

  describe('permissions', () => {
    it('STAFF and ACCOUNTANT cannot create, edit or archive (403); missing CSRF is 403', async () => {
      const p = await createProduct(team.owner, productBody(c))
      for (const agent of [team.staff, team.accountant]) {
        expect((await agent.post('/products').set(CSRF).send(productBody(c))).status).toBe(403)
        expect((await agent.patch(`/products/${p.id}`).set(CSRF).send(productBody(c))).status).toBe(403)
        expect((await agent.delete(`/products/${p.id}`).set(CSRF)).status).toBe(403)
      }
      const noCsrf = await team.owner.post('/products').send(productBody(c))
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
    })
  })
})
