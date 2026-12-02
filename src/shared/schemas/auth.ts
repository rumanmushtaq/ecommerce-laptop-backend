import { z } from 'zod'
import { ROLES } from '../roles'

export const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'At most 254 characters')
  .pipe(z.email('Enter a valid email'))
export const passwordField = z.string().min(8, 'At least 8 characters').max(128, 'At most 128 characters')

export const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1, 'Enter your password').max(128),
})
export type LoginInput = z.infer<typeof loginSchema>

export const roleSchema = z.enum(ROLES)

/** The signed-in admin user, as the API returns it. */
export interface SessionUser {
  id: string
  name: string
  email: string
  role: z.infer<typeof roleSchema>
}
