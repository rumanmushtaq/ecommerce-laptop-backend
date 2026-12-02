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
  ADMIN_ORIGIN: z.preprocess(emptyToUndefined, z.string().default('http://localhost:5190')),
  WEB_ORIGIN: z.preprocess(emptyToUndefined, z.string().default('http://localhost:5188')),
  /** Resend API key. Without it emails are logged to the console instead of sent. */
  RESEND_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_FROM: z.preprocess(emptyToUndefined, z.string().default('Noctis <onboarding@resend.dev>')),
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
})

export type AppConfig = z.infer<typeof schema>

export function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
  const result = schema.safeParse(env)
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Invalid API configuration:\n${problems}`)
  }
  return result.data
}

export const config: AppConfig = parseConfig(process.env)
export const isProduction = config.NODE_ENV === 'production'
