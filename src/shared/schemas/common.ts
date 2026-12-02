import { z } from 'zod'

/** URL-safe lower-case slug, e.g. "creative-pro". Empty → the API derives one from the name. */
export const slugField = z
  .string()
  .trim()
  .toLowerCase()
  .max(80, 'At most 80 characters')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lower-case letters, numbers and single dashes')

export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters`)
    .transform((v) => (v === '' ? undefined : v))
    .optional()

/** An uploaded image: Cloudinary secure_url + public_id, or the API's local fallback (`/api/uploads/…`, `local:…`). */
export const imageRefSchema = z.object({
  url: z.string().trim().min(1).max(500),
  publicId: z.string().trim().max(300).optional(),
})
export type ImageRef = z.infer<typeof imageRefSchema>

/** Whole paisa (Rs 1 = 100). Forms show rupees and convert with toPaisa(). */
export const paisaField = z.number().int('Whole paisa only').min(0, 'Cannot be negative').max(100_000_000_00, 'Too large')

/** Query-string flag: "true"/"1" → true, "false"/"0" → false (plain z.coerce.boolean() reads "false" as true). */
export const queryBoolean = z.preprocess((v) => (v === 'false' || v === '0' ? false : v), z.coerce.boolean()).optional()

/** List endpoints: ?page=1&pageSize=50&q=search&sort=field:asc */
export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  q: z.string().trim().max(100).optional(),
  sort: z
    .string()
    .regex(/^[a-zA-Z]+:(asc|desc)$/)
    .optional(),
})
export type ListQuery = z.infer<typeof listQuerySchema>

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}
