import { ApiException } from './api-exception'
import { CsrfGuard } from './csrf.guard'

function run(method: string, headers: Record<string, string> = {}) {
  const next = jest.fn()
  new CsrfGuard().use({ method, headers } as never, {} as never, next)
  return next
}

describe('CsrfGuard', () => {
  it('lets safe methods through without the header', () => {
    for (const m of ['GET', 'HEAD', 'OPTIONS']) expect(run(m)).toHaveBeenCalled()
  })

  it('blocks mutating methods without x-noctis-csrf: 1', () => {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(() => run(m)).toThrow(ApiException)
      expect(() => run(m, { 'x-noctis-csrf': '0' })).toThrow(ApiException)
      expect(run(m, { 'x-noctis-csrf': '1' })).toHaveBeenCalled()
    }
  })
})
