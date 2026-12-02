import type { ApiErrorBody } from '../shared'

interface IssueLike {
  path: PropertyKey[]
  message: string
}

/** Zod issues → 400 VALIDATION body. Field errors keyed by dotted path; whole-object errors become the message. */
export function validationBody(issues: readonly IssueLike[]): ApiErrorBody {
  const fields: Record<string, string> = {}
  let rootMessage: string | undefined
  for (const issue of issues) {
    if (issue.path.length === 0) {
      rootMessage ??= issue.message
      continue
    }
    const key = issue.path.map(String).join('.')
    fields[key] ??= issue.message
  }
  return {
    statusCode: 400,
    code: 'VALIDATION',
    message: rootMessage ?? 'Please fix the highlighted fields',
    fields,
  }
}

export function isZodError(e: unknown): e is { issues: IssueLike[] } {
  return (
    typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'ZodError' && Array.isArray((e as { issues?: unknown }).issues)
  )
}
