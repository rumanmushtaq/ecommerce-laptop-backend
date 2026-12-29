import path from 'node:path'
import { config as loadDotenv } from 'dotenv'
import { z } from 'zod'

// apps/api/.env (same path from src/ under ts-jest and dist/ after build). Real env vars win.
loadDotenv({ path: path.resolve(__dirname, '..', '.env'), quiet: true })

const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v)
const optionalInt = z.preprocess(emptyToUndefined, z.coerce.number().int().positive().optional())

const schema = z.object({
  DATABASE_URL: z.string({ error: 'DATABASE_URL is required' }).min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z
    .string({ error: 'JWT_SECRET is required' })
    .min(32, 'JWT_SECRET must be at least 32 characters'),
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'test', 'production']).default('development')),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(4000)),
  /**
   * Interface to listen on. Defaults to 0.0.0.0, whatever NODE_ENV says: a host's proxy and health check come from
   * outside the container, and not every host sets NODE_ENV. The local .env sets 127.0.0.1 (see .env.example), so
   * nobody on the same Wi-Fi reaches a developer's API or its open /docs.
   */
  HOST: z.preprocess(emptyToUndefined, z.string().default('0.0.0.0')),
  /** The admin panel (npm run dev there serves on 5200); password-reset links point here. */
  ADMIN_ORIGIN: z.preprocess(emptyToUndefined, z.string().default('http://localhost:5200')),
  WEB_ORIGIN: z.preprocess(emptyToUndefined, z.string().default('http://localhost:5188')),
  /** Resend API key. Without it emails are logged to the console instead of sent. */
  RESEND_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_FROM: z.preprocess(emptyToUndefined, z.string().default('Elite IT Traders <onboarding@resend.dev>')),
  /** SMTP login (e.g. a Gmail address + app password). When both are set, mail goes out over SMTP instead of Resend. */
  SMTP_USER: z.preprocess(emptyToUndefined, z.string().optional()),
  SMTP_PASS: z.preprocess(emptyToUndefined, z.string().optional()),
  SMTP_HOST: z.preprocess(emptyToUndefined, z.string().default('smtp.gmail.com')),
  /** 465 = TLS from the start, 587 = STARTTLS */
  SMTP_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(465)),
  /** argon2 iterations; lowered only in tests. */
  ARGON_TIME_COST: optionalInt,
  /** argon2 memory in KiB; lowered only in tests. */
  ARGON_MEMORY_COST: optionalInt,
  /** Cloudinary signed uploads. Without all three the admin uploads to the API itself (local mode). */
  CLOUDINARY_CLOUD_NAME: z.preprocess(emptyToUndefined, z.string().optional()),
  CLOUDINARY_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  CLOUDINARY_API_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  /** Folder for local-mode uploads; defaults to ./uploads next to src/ and dist/. */
  UPLOAD_DIR: z.preprocess(emptyToUndefined, z.string().default(path.resolve(__dirname, '..', 'uploads'))),
  /** Bearer secret Vercel Cron sends to GET /cron/recurring-expenses. Without it that route always answers 401. */
  CRON_SECRET: z.preprocess(emptyToUndefined, z.string().min(16, 'CRON_SECRET must be at least 16 characters').optional()),
  /** The website's revalidate hook (POST { tag: 'store' }), called after site content changes. Needs REVALIDATE_SECRET too. */
  WEB_REVALIDATE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https?$/, error: 'WEB_REVALIDATE_URL must be an http(s) URL' }).optional()),
  /**
   * Read the shopper's IP from X-Forwarded-For (set by the proxy in front of the API) so rate limits count each
   * shopper, not the proxy. On by itself on Vercel (VERCEL=1); set TRUST_PROXY=true behind another proxy.
   */
  TRUST_PROXY: z.preprocess((v) => v === 'true' || v === '1', z.boolean()),
  /** Swagger UI at /docs. Open in development; in production only when DOCS_PASSWORD is set, behind basic auth. */
  DOCS_USER: z.preprocess(emptyToUndefined, z.string().default('admin')),
  DOCS_PASSWORD: z.preprocess(emptyToUndefined, z.string().min(12, 'DOCS_PASSWORD must be at least 12 characters').optional()),
  /** Sent as the x-revalidate-secret header to WEB_REVALIDATE_URL. */
  REVALIDATE_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
})

export type AppConfig = z.infer<typeof schema>

export function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
  const trustProxy = env.TRUST_PROXY || (env.VERCEL === '1' ? 'true' : '')
  const result = schema.safeParse({ ...env, TRUST_PROXY: trustProxy })
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Invalid API configuration:\n${problems}`)
  }
  return result.data
}

export const config: AppConfig = parseConfig(process.env)
export const isProduction = config.NODE_ENV === 'production'
