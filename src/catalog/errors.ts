import { ApiException } from '../common/api-exception'

export const slugTaken = () => new ApiException(409, 'SLUG_TAKEN', 'That slug is already in use', { slug: 'Already in use' })
export const nameTaken = () => new ApiException(409, 'NAME_TAKEN', 'That name is already in use', { name: 'Already in use' })
export const notFound = (what: string) => new ApiException(404, 'NOT_FOUND', `${what} not found`)
export const inUse = (message: string) => new ApiException(409, 'IN_USE', message)
/** A referenced row (category, brand, supplier …) that does not exist: a form error on that field. */
export const missingRef = (field: string, message: string) =>
  new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', { [field]: message })
