import { z } from 'zod'
import { emailField, passwordField } from './auth'

/** Pakistani mobile in any common form (0300-1234567, +92 300 1234567, 923001234567) → "+923001234567". */
export const phoneField = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s()-]/g, ''))
  .pipe(z.string().regex(/^(?:\+?92|0)?3\d{9}$/, 'Enter a Pakistani mobile number, e.g. 0300 1234567'))
  .transform((v) => `+92${v.slice(-10)}`)

const nameField = z.string().trim().min(2, 'At least 2 characters').max(80, 'At most 80 characters')

export const forgotPasswordSchema = z.object({ email: emailField })
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>

export const resetPasswordSchema = z.object({
  token: z.string().min(20, 'This reset link is not valid').max(200),
  password: passwordField,
})
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password').max(128),
    newPassword: passwordField,
  })
  .refine((v) => v.currentPassword !== v.newPassword, { path: ['newPassword'], message: 'Choose a different password' })
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>

export const customerRegisterSchema = z.object({
  name: nameField,
  email: emailField,
  phone: phoneField,
  password: passwordField,
})
export type CustomerRegisterInput = z.infer<typeof customerRegisterSchema>

export const customerProfileSchema = z
  .object({ name: nameField.optional(), phone: phoneField.optional() })
  .refine((v) => v.name !== undefined || v.phone !== undefined, { message: 'Change at least one field' })
export type CustomerProfileInput = z.infer<typeof customerProfileSchema>

export const verifyEmailSchema = z.object({ token: z.string().min(20).max(200) })
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>

/** The signed-in shopper, as the API returns it. */
export interface SessionCustomer {
  id: string
  name: string
  email: string
  phone: string
  emailVerified: boolean
}

/** Shopper auth cookies (separate names from the admin's nx_* cookies). */
export const CUSTOMER_COOKIES = { access: 'nc_at', refresh: 'nc_rt' } as const
