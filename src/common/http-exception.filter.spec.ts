import { ForbiddenException, HttpException, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { ApiException } from './api-exception'
import { toErrorBody } from './http-exception.filter'

describe('toErrorBody', () => {
  it('passes ApiException bodies through', () => {
    expect(toErrorBody(new ApiException(409, 'EMAIL_TAKEN', 'Taken', { email: 'Taken' }))).toEqual({
      statusCode: 409,
      code: 'EMAIL_TAKEN',
      message: 'Taken',
      fields: { email: 'Taken' },
    })
  })

  it('maps raw zod errors to 400 VALIDATION with dotted paths', () => {
    const r = z.object({ items: z.array(z.object({ qty: z.number() })) }).safeParse({ items: [{ qty: 'x' }] })
    const body = toErrorBody(r.error)
    expect(body).toMatchObject({ statusCode: 400, code: 'VALIDATION' })
    expect(Object.keys(body.fields!)).toEqual(['items.0.qty'])
  })

  it('maps Prisma unique violations (P2002) to 409', () => {
    const err = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['email'] },
    })
    expect(toErrorBody(err)).toMatchObject({ statusCode: 409, code: 'CONFLICT', fields: { email: expect.any(String) } })
  })

  it('maps Nest HTTP exceptions to codes', () => {
    expect(toErrorBody(new NotFoundException())).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' })
    expect(toErrorBody(new ForbiddenException('Nope'))).toEqual({ statusCode: 403, code: 'FORBIDDEN', message: 'Nope' })
    expect(toErrorBody(new HttpException('Slow down', 429))).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' })
  })

  it('hides unknown errors behind a 500', () => {
    const body = toErrorBody(new Error('database password is hunter2'))
    expect(body).toEqual({ statusCode: 500, code: 'INTERNAL', message: expect.any(String) })
    expect(body.message).not.toContain('hunter2')
  })
})
