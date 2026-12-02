import { z } from 'zod'
import { emailField, passwordField, roleSchema } from './auth'

const nameField = z.string().trim().min(2, 'At least 2 characters').max(80, 'At most 80 characters')

export const createUserSchema = z.object({
  name: nameField,
  email: emailField,
  role: roleSchema,
  password: passwordField,
})
export type CreateUserInput = z.infer<typeof createUserSchema>

export const updateUserSchema = z
  .object({
    name: nameField.optional(),
    role: roleSchema.optional(),
    active: z.boolean().optional(),
    password: passwordField.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Change at least one field' })
export type UpdateUserInput = z.infer<typeof updateUserSchema>

/** A row in the admin Team table. Dates are ISO strings. */
export interface TeamMember {
  id: string
  name: string
  email: string
  role: z.infer<typeof roleSchema>
  active: boolean
  lastLoginAt: string | null
  createdAt: string
}
