import 'reflect-metadata'
import type { INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import cookieParser from 'cookie-parser'
import { json, type NextFunction, type Request, type Response } from 'express'
import { config } from './config'
import { AppModule } from './app.module'
import { setupDocs } from './docs/swagger'
import { AllExceptionsFilter } from './common/http-exception.filter'
import { securityHeaders } from './common/security-headers'

export interface CreateAppOptions {
  /**
   * Requests per IP per minute on each throttled auth route (logins, register, forgot-password,
   * resend-verification). Production uses 5; tests raise it so only the throttle test hits it.
   */
  loginLimit?: number
  /** Requests per IP per minute on POST /store/bag/quote and /checkout/quote. Production uses 60; tests raise it the same way. */
  bagQuoteLimit?: number
  /** Orders per IP per minute (POST /checkout). Production uses 10. */
  checkoutLimit?: number
  /** Requests per IP per minute on GET /track and POST /returns. Production uses 20. */
  trackLimit?: number
  /** Requests per IP per minute on GET /cron/recurring-expenses. Production uses 10 (Vercel calls it once a day). */
  cronLimit?: number
  /** Take the client IP from X-Forwarded-For. Defaults to TRUST_PROXY (on by itself on Vercel). */
  trustProxy?: boolean
  /** Serve Swagger UI at /docs (main.ts; see setupDocs for when it is on). */
  docs?: boolean
}

/** Builds and initialises the API. Shared by main.ts and the e2e tests. */
export async function createApp(options: CreateAppOptions = {}): Promise<INestApplication> {
  const limits = {
    loginLimit: options.loginLimit ?? 5,
    bagQuoteLimit: options.bagQuoteLimit ?? 60,
    checkoutLimit: options.checkoutLimit ?? 10,
    trackLimit: options.trackLimit ?? 20,
    cronLimit: options.cronLimit ?? 10,
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(limits), {
    logger: config.NODE_ENV === 'test' ? ['error', 'warn'] : ['log', 'error', 'warn'],
  })
  app.disable('x-powered-by')
  app.use(securityHeaders(config.NODE_ENV === 'production'))
  if (options.trustProxy ?? config.TRUST_PROXY) app.set('trust proxy', true)
  app.use(cookieParser())
  // A batch of sheet rows with long descriptions is bigger than the default 100 KB body
  // (wrapped: Nest skips its own body parser for every route when it finds one registered by name)
  const importBody = json({ limit: '1mb' })
  app.use('/products/import', (req: Request, res: Response, next: NextFunction) => importBody(req, res, next))
  app.useGlobalFilters(new AllExceptionsFilter())
  if (options.docs) setupDocs(app, config)
  await app.init()
  return app
}
