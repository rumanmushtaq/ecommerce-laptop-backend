import { Inject, Injectable, Logger } from '@nestjs/common'
import type { AppConfig } from '../config'

export interface MailMessage {
  to: string
  subject: string
  html: string
  text: string
}

/**
 * How mail leaves the API:
 * - `resend`: POST to Resend's HTTP API (RESEND_API_KEY set)
 * - `console`: log recipient, subject and links (no key, local development)
 * - `memory`: keep messages in `outbox` for the e2e tests (NODE_ENV=test)
 */
export interface MailSettings {
  mode: 'resend' | 'console' | 'memory'
  apiKey?: string
  from: string
}

export const MAIL_SETTINGS = Symbol('MAIL_SETTINGS')
export const RESEND_URL = 'https://api.resend.com/emails'
const OUTBOX_LIMIT = 50

export function mailSettingsFromConfig(c: Pick<AppConfig, 'NODE_ENV' | 'RESEND_API_KEY' | 'MAIL_FROM'>): MailSettings {
  if (c.NODE_ENV === 'test') return { mode: 'memory', from: c.MAIL_FROM }
  if (c.RESEND_API_KEY) return { mode: 'resend', apiKey: c.RESEND_API_KEY, from: c.MAIL_FROM }
  return { mode: 'console', from: c.MAIL_FROM }
}

@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail')
  /** Last messages sent in `memory` mode, oldest first. */
  readonly outbox: MailMessage[] = []

  constructor(@Inject(MAIL_SETTINGS) private readonly settings: MailSettings) {}

  /**
   * Sends one email. Never throws: a failed send is logged, so a mail outage cannot break
   * sign-up or leak whether an account exists. Callers need not await it.
   */
  async send(message: MailMessage): Promise<void> {
    try {
      if (this.settings.mode === 'memory') {
        this.outbox.push(message)
        if (this.outbox.length > OUTBOX_LIMIT) this.outbox.shift()
        return
      }
      if (this.settings.mode === 'console') {
        const links = message.text.match(/https?:\/\/\S+/g) ?? []
        this.logger.log(`[no RESEND_API_KEY] "${message.subject}" to ${message.to}${links.length ? ` → ${links.join(' ')}` : ''}`)
        return
      }
      const res = await fetch(RESEND_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.settings.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: this.settings.from, to: [message.to], subject: message.subject, html: message.html, text: message.text }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300)
        this.logger.error(`Resend refused "${message.subject}" to ${message.to}: ${res.status} ${detail}`)
      }
    } catch (e) {
      this.logger.error(`Could not send "${message.subject}" to ${message.to}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** Test helper: the newest message sent to an address. */
  lastTo(to: string): MailMessage | undefined {
    for (let i = this.outbox.length - 1; i >= 0; i--) if (this.outbox[i].to === to) return this.outbox[i]
    return undefined
  }
}
