import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { ExpenseCategoryDto, ExpenseDto, ExpensePage } from '../src/shared'
import { addDays, karachiDate } from '../src/common/karachi'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, TINY_PNG, makeTeam, resetDb, startApp } from './helpers'
import type { Team } from './helpers'
import { makeCategory, makeExpense, resetMoney } from './money-fixture'

const RECEIPT = { url: 'https://res.cloudinary.com/demo/image/upload/v1/receipts/r1.jpg', publicId: 'receipts/r1' }

describe('Expense categories and expenses', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  const http = () => request(app.getHttpServer())
  const today = () => karachiDate()

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    team = await makeTeam(app, db)
  })
  beforeEach(async () => {
    await resetMoney(db)
    await db.auditLog.deleteMany()
  })
  afterAll(async () => {
    await app.close()
  })

  const expenseBody = (categoryId: string, extra: Record<string, unknown> = {}) => ({
    categoryId,
    title: 'Shop rent',
    amount: 150_000_00,
    date: today(),
    paymentMethod: 'BANK_TRANSFER',
    vendor: 'Gulberg Plaza',
    note: 'December',
    ...extra,
  })

  // ---------- Categories ----------

  describe('/expense-categories', () => {
    it('lists categories by name (ignoring case) with expense and recurring counts', async () => {
      const rent = await makeCategory(db, 'Rent')
      await makeCategory(db, 'marketing', '#f59e0b')
      await makeCategory(db, 'Utilities')
      await makeExpense(db, { categoryId: rent.id, amount: 100, date: today() })
      await makeExpense(db, { categoryId: rent.id, amount: 200, date: today() })
      await db.recurringExpense.create({ data: { categoryId: rent.id, title: 'Rent', amount: 100, dayOfMonth: 1, paymentMethod: 'CASH' } })

      const res = await team.accountant.get('/expense-categories')
      expect(res.status).toBe(200)
      expect((res.body.items as ExpenseCategoryDto[]).map((c) => c.name)).toEqual(['marketing', 'Rent', 'Utilities'])
      expect(res.body.items[1]).toEqual({ id: rent.id, name: 'Rent', color: '#ff7a1a', expenseCount: 2, recurringCount: 1 })
    })

    it('creates a category (colour defaults) and writes an audit row', async () => {
      const res = await team.owner.post('/expense-categories').set(CSRF).send({ name: '  Packaging ' })
      expect(res.status).toBe(201)
      expect(res.body).toEqual({ id: expect.any(String), name: 'Packaging', color: '#ff7a1a', expenseCount: 0, recurringCount: 0 })
      const log = await db.auditLog.findFirstOrThrow({ where: { action: 'expenseCategory.create' } })
      expect(log).toMatchObject({ userId: team.ids.owner, entity: 'ExpenseCategory', entityId: res.body.id })
    })

    it('refuses a name that exists in any case (409 NAME_TAKEN) on create and rename', async () => {
      await makeCategory(db, 'Rent')
      const other = await makeCategory(db, 'Software')
      const dup = await team.accountant.post('/expense-categories').set(CSRF).send({ name: 'RENT' })
      expect(dup.status).toBe(409)
      expect(dup.body).toMatchObject({ code: 'NAME_TAKEN', fields: { name: expect.any(String) } })
      const rename = await team.accountant.patch(`/expense-categories/${other.id}`).set(CSRF).send({ name: 'rent' })
      expect(rename.status).toBe(409)
      expect(rename.body.code).toBe('NAME_TAKEN')
    })

    it('validates name and colour (400)', async () => {
      const res = await team.owner.post('/expense-categories').set(CSRF).send({ name: 'R', color: 'orange' })
      expect(res.status).toBe(400)
      expect(Object.keys(res.body.fields).sort()).toEqual(['color', 'name'])
      expect((await team.owner.post('/expense-categories').set(CSRF).send({})).status).toBe(400)
    })

    it('renames without touching the colour, recolours, and can change the case of its own name', async () => {
      const c = await makeCategory(db, 'Rent', '#123456')
      const renamed = await team.owner.patch(`/expense-categories/${c.id}`).set(CSRF).send({ name: 'Shop rent' })
      expect(renamed.status).toBe(200)
      expect(renamed.body).toMatchObject({ name: 'Shop rent', color: '#123456' })
      const recoloured = await team.owner.patch(`/expense-categories/${c.id}`).set(CSRF).send({ color: '#abcdef' })
      expect(recoloured.body).toMatchObject({ name: 'Shop rent', color: '#abcdef' })
      const recased = await team.owner.patch(`/expense-categories/${c.id}`).set(CSRF).send({ name: 'SHOP RENT' })
      expect(recased.status).toBe(200)
      expect(recased.body.name).toBe('SHOP RENT')
      expect(await db.auditLog.count({ where: { action: 'expenseCategory.update', entityId: c.id } })).toBe(3)
    })

    it('answers 404 for an unknown id on PATCH and DELETE', async () => {
      expect((await team.owner.patch('/expense-categories/nope').set(CSRF).send({ name: 'Xyz' })).status).toBe(404)
      const del = await team.owner.delete('/expense-categories/nope').set(CSRF)
      expect(del.status).toBe(404)
      expect(del.body.code).toBe('NOT_FOUND')
    })

    it('deletes an unused category (204) but not one with expenses or recurring expenses (409 IN_USE)', async () => {
      const free = await makeCategory(db, 'Free')
      const withExpense = await makeCategory(db, 'Used')
      const withRecurring = await makeCategory(db, 'Monthly')
      await makeExpense(db, { categoryId: withExpense.id, amount: 100, date: today() })
      await db.recurringExpense.create({ data: { categoryId: withRecurring.id, title: 'Rent', amount: 100, dayOfMonth: 1, paymentMethod: 'CASH' } })

      expect((await team.accountant.delete(`/expense-categories/${free.id}`).set(CSRF)).status).toBe(204)
      for (const c of [withExpense, withRecurring]) {
        const res = await team.accountant.delete(`/expense-categories/${c.id}`).set(CSRF)
        expect(res.status).toBe(409)
        expect(res.body.code).toBe('IN_USE')
      }
      expect(await db.expenseCategory.count()).toBe(2)
      expect(await db.auditLog.findFirst({ where: { action: 'expenseCategory.delete', entityId: free.id } })).toMatchObject({ data: { name: 'Free' } })
    })

    it('lets OWNER and ACCOUNTANT in; MANAGER and STAFF get 403; signed-out 401; writes need CSRF', async () => {
      const c = await makeCategory(db, 'Rent')
      for (const role of ['owner', 'accountant'] as const) expect((await team[role].get('/expense-categories')).status).toBe(200)
      for (const role of ['manager', 'staff'] as const) {
        expect((await team[role].get('/expense-categories')).status).toBe(403)
        expect((await team[role].post('/expense-categories').set(CSRF).send({ name: 'Other' })).status).toBe(403)
        expect((await team[role].patch(`/expense-categories/${c.id}`).set(CSRF).send({ name: 'Other' })).status).toBe(403)
        expect((await team[role].delete(`/expense-categories/${c.id}`).set(CSRF)).status).toBe(403)
      }
      expect((await http().get('/expense-categories')).status).toBe(401)
      const noCsrf = await team.owner.post('/expense-categories').send({ name: 'Other' })
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
    })
  })

  // ---------- Expenses ----------

  describe('/expenses', () => {
    let rent: string
    let ads: string
    beforeEach(async () => {
      rent = (await makeCategory(db, 'Rent')).id
      ads = (await makeCategory(db, 'Marketing', '#f59e0b')).id
    })

    it('creates an expense with the current user as createdBy and an audit row', async () => {
      const res = await team.accountant.post('/expenses').set(CSRF).send(expenseBody(rent, { receipt: RECEIPT }))
      expect(res.status).toBe(201)
      expect(res.body).toEqual<ExpenseDto>({
        id: expect.any(String),
        title: 'Shop rent',
        amount: 150_000_00,
        date: today(),
        paymentMethod: 'BANK_TRANSFER',
        vendor: 'Gulberg Plaza',
        note: 'December',
        receipt: RECEIPT,
        category: { id: rent, name: 'Rent', color: '#ff7a1a' },
        recurringId: null,
        createdBy: { id: team.ids.accountant, name: 'Accountant User' },
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      })
      const log = await db.auditLog.findFirstOrThrow({ where: { action: 'expense.create', entityId: res.body.id } })
      expect(log).toMatchObject({ userId: team.ids.accountant, data: { title: 'Shop rent', amount: 150_000_00, date: today() } })
    })

    it('stores empty vendor/note as null and a receipt without publicId', async () => {
      const res = await team.owner.post('/expenses').set(CSRF).send(expenseBody(rent, { vendor: '  ', note: '', receipt: { url: '/api/uploads/receipts/abc12345.png' } }))
      expect(res.status).toBe(201)
      expect(res.body).toMatchObject({ vendor: null, note: null, receipt: { url: '/api/uploads/receipts/abc12345.png', publicId: null } })
    })

    it('answers 400 on fields.categoryId when the category does not exist', async () => {
      const res = await team.owner.post('/expenses').set(CSRF).send(expenseBody('no-such-category'))
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ code: 'VALIDATION', fields: { categoryId: expect.any(String) } })
      expect(await db.expense.count()).toBe(0)
    })

    it('accepts dates up to tomorrow (Karachi) and refuses later ones with "Can\'t be in the future"', async () => {
      expect((await team.owner.post('/expenses').set(CSRF).send(expenseBody(rent, { date: addDays(today(), 1) }))).status).toBe(201)
      const late = await team.owner.post('/expenses').set(CSRF).send(expenseBody(rent, { date: addDays(today(), 2) }))
      expect(late.status).toBe(400)
      expect(late.body.fields).toEqual({ date: "Can't be in the future" })
      // Old dates are fine
      expect((await team.owner.post('/expenses').set(CSRF).send(expenseBody(rent, { date: '2020-02-29' }))).status).toBe(201)
    })

    it('validates the body (400 with field messages)', async () => {
      const res = await team.owner.post('/expenses').set(CSRF).send({ categoryId: rent, title: 'X', amount: 0, date: '2026-02-30', paymentMethod: 'CHEQUE' })
      expect(res.status).toBe(400)
      expect(Object.keys(res.body.fields).sort()).toEqual(['amount', 'date', 'paymentMethod', 'title'])
      const fraction = await team.owner.post('/expenses').set(CSRF).send(expenseBody(rent, { amount: 10.5 }))
      expect(fraction.status).toBe(400)
      expect(fraction.body.fields.amount).toBeDefined()
    })

    it('lists with filters, sort, paging and the total of every matching row', async () => {
      await makeExpense(db, { categoryId: rent, title: 'Rent Oct', amount: 100_00, date: '2026-10-01', paymentMethod: 'BANK_TRANSFER' })
      await makeExpense(db, { categoryId: rent, title: 'Rent Nov', amount: 200_00, date: '2026-11-01', paymentMethod: 'BANK_TRANSFER', vendor: 'Gulberg Plaza' })
      await makeExpense(db, { categoryId: ads, title: 'Instagram', amount: 30_00, date: '2026-11-15', paymentMethod: 'CARD', note: 'Black Friday boost' })
      await makeExpense(db, { categoryId: ads, title: 'Flyers', amount: 5_00, date: '2026-11-30', paymentMethod: 'CASH' })

      const all = (await team.accountant.get('/expenses')).body as ExpensePage
      expect(all.items.map((e) => e.title)).toEqual(['Flyers', 'Instagram', 'Rent Nov', 'Rent Oct'])
      expect(all).toMatchObject({ total: 4, page: 1, pageSize: 50, totalAmount: 335_00 })

      const nov = (await team.accountant.get('/expenses').query({ from: '2026-11-01', to: '2026-11-30' })).body as ExpensePage
      expect(nov.items.map((e) => e.title)).toEqual(['Flyers', 'Instagram', 'Rent Nov'])
      expect(nov.totalAmount).toBe(235_00)

      const byCat = (await team.accountant.get('/expenses').query({ categoryId: ads })).body as ExpensePage
      expect(byCat).toMatchObject({ total: 2, totalAmount: 35_00 })
      const byMethod = (await team.accountant.get('/expenses').query({ paymentMethod: 'BANK_TRANSFER' })).body as ExpensePage
      expect(byMethod.totalAmount).toBe(300_00)

      // q matches title, vendor and note, any case
      expect(((await team.accountant.get('/expenses').query({ q: 'gulberg' })).body as ExpensePage).items.map((e) => e.title)).toEqual(['Rent Nov'])
      expect(((await team.accountant.get('/expenses').query({ q: 'FRIDAY' })).body as ExpensePage).items.map((e) => e.title)).toEqual(['Instagram'])
      expect(((await team.accountant.get('/expenses').query({ q: '100%_' })).body as ExpensePage).total).toBe(0)

      const cheap = (await team.accountant.get('/expenses').query({ sort: 'amount:asc', pageSize: 2, page: 2 })).body as ExpensePage
      expect(cheap.items.map((e) => e.amount)).toEqual([100_00, 200_00])
      // The page is two rows but totalAmount covers every matching row
      expect(cheap).toMatchObject({ total: 4, page: 2, pageSize: 2, totalAmount: 335_00 })

      // Unknown sort falls back to date:desc; bad query values are 400
      expect(((await team.accountant.get('/expenses').query({ sort: 'vendor:asc' })).body as ExpensePage).items[0].title).toBe('Flyers')
      expect((await team.accountant.get('/expenses').query({ from: '2026-13-01' })).status).toBe(400)
      expect((await team.accountant.get('/expenses').query({ paymentMethod: 'CHEQUE' })).status).toBe(400)
      expect((await team.accountant.get('/expenses').query({ pageSize: 500 })).status).toBe(400)
    })

    it('answers an empty page with totalAmount 0', async () => {
      const res = await team.owner.get('/expenses').query({ from: '2030-01-01' })
      expect(res.body).toEqual({ items: [], total: 0, page: 1, pageSize: 50, totalAmount: 0 })
    })

    it('gets one expense, 404 when missing', async () => {
      const e = await makeExpense(db, { categoryId: rent, amount: 100, date: '2026-11-01' })
      const res = await team.owner.get(`/expenses/${e.id}`)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ id: e.id, date: '2026-11-01', createdBy: null, receipt: null })
      expect((await team.owner.get('/expenses/nope')).status).toBe(404)
    })

    it('PATCH replaces every field: omitted receipt keeps it, null removes it, omitted vendor clears it', async () => {
      const created = (await team.owner.post('/expenses').set(CSRF).send(expenseBody(rent, { receipt: RECEIPT }))).body as ExpenseDto
      const { vendor: _v, note: _n, ...withoutOptional } = expenseBody(ads, { title: 'Instagram ads', amount: 25_000_00, paymentMethod: 'CARD', date: '2026-11-05' })
      const kept = await team.accountant.patch(`/expenses/${created.id}`).set(CSRF).send(withoutOptional)
      expect(kept.status).toBe(200)
      expect(kept.body).toMatchObject({
        title: 'Instagram ads',
        amount: 25_000_00,
        paymentMethod: 'CARD',
        date: '2026-11-05',
        category: { id: ads, name: 'Marketing' },
        vendor: null,
        note: null,
        receipt: RECEIPT,
        // createdBy stays the person who entered it
        createdBy: { id: team.ids.owner },
      })
      const removed = await team.accountant.patch(`/expenses/${created.id}`).set(CSRF).send({ ...withoutOptional, receipt: null })
      expect(removed.body.receipt).toBeNull()
      const log = await db.auditLog.findFirstOrThrow({ where: { action: 'expense.update', entityId: created.id }, orderBy: { createdAt: 'desc' } })
      expect(log.data).toMatchObject({ receipt: 'removed' })
    })

    it('PATCH checks the category, the date and that the expense exists', async () => {
      const e = await makeExpense(db, { categoryId: rent, amount: 100, date: '2026-11-01' })
      expect((await team.owner.patch(`/expenses/${e.id}`).set(CSRF).send(expenseBody('missing'))).body.fields).toHaveProperty('categoryId')
      expect((await team.owner.patch(`/expenses/${e.id}`).set(CSRF).send(expenseBody(rent, { date: addDays(today(), 5) }))).status).toBe(400)
      expect((await team.owner.patch('/expenses/nope').set(CSRF).send(expenseBody(rent))).status).toBe(404)
      // A PATCH must be complete (full replace)
      const partial = await team.owner.patch(`/expenses/${e.id}`).set(CSRF).send({ title: 'Only the title' })
      expect(partial.status).toBe(400)
    })

    it('deletes for good (204); the audit row keeps title and amount; a second delete is 404', async () => {
      const e = await makeExpense(db, { categoryId: rent, title: 'Wrong entry', amount: 999_00, date: '2026-11-01' })
      expect((await team.accountant.delete(`/expenses/${e.id}`).set(CSRF)).status).toBe(204)
      expect(await db.expense.count()).toBe(0)
      const log = await db.auditLog.findFirstOrThrow({ where: { action: 'expense.delete', entityId: e.id } })
      expect(log).toMatchObject({ userId: team.ids.accountant, data: { title: 'Wrong entry', amount: 999_00, date: '2026-11-01' } })
      expect((await team.accountant.delete(`/expenses/${e.id}`).set(CSRF)).status).toBe(404)
    })

    it('exports matching rows as CSV with the contract header, quoting and rupee amounts', async () => {
      await makeExpense(db, { categoryId: rent, title: 'Rent, November', amount: 150_000_00, date: '2026-11-01', paymentMethod: 'BANK_TRANSFER', vendor: 'Gulberg "Plaza"' })
      await makeExpense(db, { categoryId: ads, title: '=cmd()', amount: 1_250_50, date: '2026-11-15', paymentMethod: 'JAZZCASH', note: 'two\nlines' })
      await db.expense.updateMany({ where: { title: '=cmd()' }, data: { receiptUrl: 'https://res.cloudinary.com/demo/r.jpg' } })
      await makeExpense(db, { categoryId: ads, title: 'Old', amount: 1, date: '2026-01-01' })

      const res = await team.accountant.get('/expenses/export.csv').query({ from: '2026-11-01' })
      expect(res.status).toBe(200)
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8')
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="expenses-\d{4}-\d{2}-\d{2}\.csv"$/)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.text).toBe(
        '﻿Date,Title,Category,Amount (Rs),Payment method,Vendor,Note,Receipt\r\n' +
          `2026-11-15,'=cmd(),Marketing,1250.5,JazzCash,,"two\nlines",https://res.cloudinary.com/demo/r.jpg\r\n` +
          '2026-11-01,"Rent, November",Rent,150000,Bank transfer,"Gulberg ""Plaza""",,\r\n',
      )
    })

    it('exports only the header when nothing matches, and ignores paging', async () => {
      await makeExpense(db, { categoryId: rent, amount: 100, date: '2026-11-01' })
      await makeExpense(db, { categoryId: rent, amount: 100, date: '2026-11-02' })
      const none = await team.owner.get('/expenses/export.csv').query({ q: 'nothing like this' })
      expect(none.text).toBe('﻿Date,Title,Category,Amount (Rs),Payment method,Vendor,Note,Receipt\r\n')
      const paged = await team.owner.get('/expenses/export.csv').query({ pageSize: 1 })
      expect(paged.text.trim().split('\r\n')).toHaveLength(3)
    })

    it('lets OWNER and ACCOUNTANT in; MANAGER and STAFF get 403 on every route; signed-out 401', async () => {
      const e = await makeExpense(db, { categoryId: rent, amount: 100, date: '2026-11-01' })
      for (const role of ['manager', 'staff'] as const) {
        const a = team[role]
        expect((await a.get('/expenses')).status).toBe(403)
        expect((await a.get('/expenses/export.csv')).status).toBe(403)
        expect((await a.get(`/expenses/${e.id}`)).status).toBe(403)
        expect((await a.post('/expenses').set(CSRF).send(expenseBody(rent))).status).toBe(403)
        expect((await a.patch(`/expenses/${e.id}`).set(CSRF).send(expenseBody(rent))).status).toBe(403)
        expect((await a.delete(`/expenses/${e.id}`).set(CSRF)).status).toBe(403)
      }
      for (const role of ['owner', 'accountant'] as const) {
        expect((await team[role].get('/expenses')).status).toBe(200)
        expect((await team[role].get('/expenses/export.csv')).status).toBe(200)
      }
      expect((await http().get('/expenses')).status).toBe(401)
      expect((await http().get('/expenses/export.csv')).status).toBe(401)
      expect((await team.owner.post('/expenses').send(expenseBody(rent))).status).toBe(403)
      expect(await db.expense.count()).toBe(1)
    })
  })

  // ---------- Receipt uploads ----------

  describe('receipt uploads', () => {
    const upload = (agent: Team['owner'], folder: string) =>
      agent.post('/uploads/local').set(CSRF).field('folder', folder).attach('file', TINY_PNG, { filename: 'receipt.png', contentType: 'image/png' })

    it('signs and stores receipts for expenses.edit (OWNER, ACCOUNTANT) only', async () => {
      for (const role of ['owner', 'accountant'] as const) {
        expect((await team[role].post('/uploads/sign').set(CSRF).send({ folder: 'receipts' })).body).toEqual({ mode: 'local' })
        const res = await upload(team[role], 'receipts')
        expect(res.status).toBe(201)
        expect(res.body.url).toMatch(/^\/api\/uploads\/receipts\/[a-z0-9]+\.png$/)
        expect(res.body.publicId).toMatch(/^local:receipts\//)
      }
      // MANAGER has catalog.edit but not expenses.edit; STAFF has neither
      for (const role of ['manager', 'staff'] as const) {
        expect((await team[role].post('/uploads/sign').set(CSRF).send({ folder: 'receipts' })).status).toBe(403)
        expect((await upload(team[role], 'receipts')).status).toBe(403)
      }
    })

    it('keeps the catalog folders as they were: MANAGER yes, ACCOUNTANT (purchasing.manage) yes, STAFF no', async () => {
      expect((await team.manager.post('/uploads/sign').set(CSRF).send({ folder: 'products' })).status).toBe(200)
      expect((await team.accountant.post('/uploads/sign').set(CSRF).send({ folder: 'brands' })).status).toBe(200)
      expect((await team.staff.post('/uploads/sign').set(CSRF).send({ folder: 'products' })).status).toBe(403)
      const bad = await team.owner.post('/uploads/sign').set(CSRF).send({ folder: 'invoices' })
      expect(bad.status).toBe(400)
      expect(bad.body.fields.folder).toContain('receipts')
    })
  })
})
