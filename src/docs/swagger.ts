import type { INestApplication } from '@nestjs/common'
import { ModulesContainer } from '@nestjs/core'
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger'
import type { NextFunction, Request, Response } from 'express'
import { timingSafeEqual } from 'node:crypto'
import { z, type ZodType } from 'zod'
import { ZodPipe } from '../common/zod.pipe'
import type { AppConfig } from '../config'

/** Nest's own metadata key and param types (`@nestjs/common` constants / RouteParamtypes). */
const ROUTE_ARGS_METADATA = '__routeArguments__'
const BODY = 3
const QUERY = 4

export const DOCS_PATH = 'docs'

type Operation = { operationId?: string; tags?: string[]; parameters?: unknown[]; requestBody?: unknown }

/** JSON Schema for what a client sends (input side of transforms and defaults). */
function jsonSchema(schema: ZodType): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>
  return rest
}

function zodArgs(controller: object, method: string): { body?: ZodType; query?: ZodType } {
  const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {}) as Record<string, { pipes?: unknown[] }>
  const found: { body?: ZodType; query?: ZodType } = {}
  for (const [key, arg] of Object.entries(args)) {
    const pipe = arg.pipes?.find((p): p is ZodPipe<unknown> => p instanceof ZodPipe)
    if (!pipe) continue
    const type = Number(key.split(':')[0])
    if (type === BODY) found.body = pipe.schema
    if (type === QUERY) found.query = pipe.schema
  }
  return found
}

/**
 * Builds the OpenAPI document. Routes validate with `@Body(new ZodPipe(schema))` rather than DTO classes, so the
 * request bodies and query parameters come from those zod schemas.
 */
export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const options = new DocumentBuilder()
    .setTitle('Noctis API')
    .setDescription(
      'Admin, store and checkout API. Sign in with POST /auth/login (staff) or /account/login (shopper): the cookie is ' +
        'then sent with every request from this page. The x-noctis-csrf header that writes need is added for you. Money is paisa.',
    )
    .setVersion('1')
    .build()
  const doc = SwaggerModule.createDocument(app, options, {
    operationIdFactory: (controllerKey, methodKey) => `${controllerKey}.${methodKey}`,
  })

  const controllers = new Map<string, object>()
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      // Nest stores route-argument metadata on the controller class itself
      const type = wrapper.metatype as { name?: string } | null
      if (type?.name) controllers.set(type.name, type)
    }
  }

  for (const [path, item] of Object.entries(doc.paths)) {
    const tag = path.split('/')[1] || 'root'
    for (const op of Object.values(item) as Operation[]) {
      if (!op?.operationId) continue
      op.tags = [tag]
      const [controllerName, method] = op.operationId.split('.')
      const controller = controllers.get(controllerName)
      if (!controller) continue
      const { body, query } = zodArgs(controller, method)
      if (body) op.requestBody = { required: true, content: { 'application/json': { schema: jsonSchema(body) } } }
      if (query) {
        const schema = jsonSchema(query) as { properties?: Record<string, unknown>; required?: string[] }
        const fromQuery = Object.entries(schema.properties ?? {}).map(([name, s]) => ({
          name,
          in: 'query',
          required: schema.required?.includes(name) ?? false,
          schema: s,
        }))
        op.parameters = [...((op.parameters ?? []) as { in?: string }[]).filter((p) => p.in !== 'query'), ...fromQuery]
      }
    }
  }
  return doc
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Basic auth in front of the docs when DOCS_PASSWORD is set. */
export function docsGate(user: string, password: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.headers.authorization ?? ''
    const [scheme, encoded] = header.split(' ')
    if (scheme === 'Basic' && encoded) {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8')
      const i = decoded.indexOf(':')
      if (i > 0 && sameText(decoded.slice(0, i), user) && sameText(decoded.slice(i + 1), password)) return next()
    }
    res.setHeader('WWW-Authenticate', 'Basic realm="Noctis API docs", charset="UTF-8"')
    res.status(401).send('Sign in to see the API docs')
  }
}

/**
 * Serves Swagger UI at /docs and the JSON at /docs-json.
 * Development: open. Production: only when DOCS_PASSWORD is set, behind basic auth (DOCS_USER, default "admin").
 * Tests: off.
 */
export function docsEnabled(c: Pick<AppConfig, 'NODE_ENV' | 'DOCS_PASSWORD'>): boolean {
  if (c.NODE_ENV === 'test') return false
  return c.NODE_ENV !== 'production' || Boolean(c.DOCS_PASSWORD)
}

/** Must run before app.init(), which installs the 404 handler. */
export function setupDocs(app: INestApplication, c: Pick<AppConfig, 'NODE_ENV' | 'DOCS_USER' | 'DOCS_PASSWORD'>): boolean {
  if (!docsEnabled(c)) return false
  if (c.DOCS_PASSWORD) app.use([`/${DOCS_PATH}`, `/${DOCS_PATH}-json`], docsGate(c.DOCS_USER, c.DOCS_PASSWORD))
  SwaggerModule.setup(DOCS_PATH, app, () => buildOpenApi(app), {
    customSiteTitle: 'Noctis API docs',
    swaggerOptions: {
      persistAuthorization: true,
      withCredentials: true,
      // Every write needs the CSRF header; add it so "Try it out" works.
      requestInterceptor: function (req: { headers: Record<string, string> }) {
        req.headers['x-noctis-csrf'] = '1'
        return req
      },
    },
  })
  return true
}
