import { createHash } from 'node:crypto'

/**
 * Cloudinary upload signature: the params sorted by name as `a=1&b=2`, the API secret appended,
 * SHA-1 hex. (Cloudinary excludes file, cloud_name, resource_type and api_key; callers pass only signed params.)
 */
export function cloudinarySignature(params: Record<string, string | number>, apiSecret: string): string {
  const toSign = Object.keys(params)
    .filter((k) => params[k] !== '' && params[k] !== undefined)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&')
  return createHash('sha1').update(toSign + apiSecret).digest('hex')
}
