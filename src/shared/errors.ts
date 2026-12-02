/** Shape of every error body the API returns. `fields` maps form paths to messages. */
export interface ApiErrorBody {
  statusCode: number
  code: string
  message: string
  fields?: Record<string, string>
}

/** Header every mutating request must carry (CSRF defence alongside SameSite=Lax cookies). */
export const CSRF_HEADER = 'x-noctis-csrf'
export const AUTH_COOKIES = { access: 'nx_at', refresh: 'nx_rt' } as const
