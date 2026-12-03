import { Injectable, Logger } from '@nestjs/common'
import { config } from '../config'

/** How long a save waits for the website before giving up (the 60 s revalidate covers it anyway). */
export const REVALIDATE_TIMEOUT_MS = 3000

/**
 * Tells the website to drop its cached store pages after site content changes: POST { tag: 'store' } with the
 * x-revalidate-secret header. Only when WEB_REVALIDATE_URL and REVALIDATE_SECRET are both set; a failure is logged,
 * never shown to the admin (the change is saved either way).
 */
@Injectable()
export class WebRevalidator {
  private readonly logger = new Logger('WebRevalidator')

  async revalidate(): Promise<void> {
    const url = config.WEB_REVALIDATE_URL
    const secret = config.REVALIDATE_SECRET
    if (!url || !secret) return
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-revalidate-secret': secret },
        body: JSON.stringify({ tag: 'store' }),
        signal: AbortSignal.timeout(REVALIDATE_TIMEOUT_MS),
      })
      if (!res.ok) this.logger.warn(`Website revalidate answered ${res.status}`)
    } catch (e) {
      this.logger.warn(`Website revalidate failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}
