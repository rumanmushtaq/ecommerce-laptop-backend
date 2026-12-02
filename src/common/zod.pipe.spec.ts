import { HttpStatus } from '@nestjs/common'
import { createUserSchema, loginSchema, updateUserSchema } from '../shared'
import { z } from 'zod'
import { ApiException } from './api-exception'
import { ZodPipe } from './zod.pipe'

function errorOf(fn: () => unknown): ApiException {
  try {
    fn()
  } catch (e) {
    return e as ApiException
  }
  throw new Error('expected the pipe to throw')
}

describe('ZodPipe', () => {
  it('returns the parsed (normalised) value', () => {
    const pipe = new ZodPipe(loginSchema)
    expect(pipe.transform({ email: '  A@B.PK ', password: 'secret-pw' })).toEqual({ email: 'a@b.pk', password: 'secret-pw' })
  })

  it('throws 400 VALIDATION with one message per dotted field path', () => {
    const pipe = new ZodPipe(z.object({ address: z.object({ city: z.string().min(2, 'Too short') }), age: z.number() }))
    const err = errorOf(() => pipe.transform({ address: { city: 'X' }, age: 'old' }))
    expect(err).toBeInstanceOf(ApiException)
    expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST)
    const body = err.getResponse() as Record<string, unknown>
    expect(body).toMatchObject({ statusCode: 400, code: 'VALIDATION' })
    expect(body.fields).toEqual({ 'address.city': 'Too short', age: expect.any(String) })
  })

  it('reports field errors from the shared schemas', () => {
    const err = errorOf(() => new ZodPipe(createUserSchema).transform({ name: 'Sara', email: 'bad', role: 'STAFF', password: 'short' }))
    expect(Object.keys((err.getResponse() as { fields: object }).fields).sort()).toEqual(['email', 'password'])
  })

  it('puts a whole-object error into the message', () => {
    const err = errorOf(() => new ZodPipe(updateUserSchema).transform({}))
    expect(err.getResponse()).toMatchObject({ code: 'VALIDATION', message: 'Change at least one field', fields: {} })
  })

  it('rejects a missing body', () => {
    expect(errorOf(() => new ZodPipe(loginSchema).transform(undefined)).getStatus()).toBe(400)
  })
})
