import { Inject, Injectable, Logger } from '@nestjs/common'
import { waitUntil } from '@vercel/functions'
import nodemailer, { type Transporter } from 'nodemailer'
import type { AppConfig } from '../config'

export interface MailMessage {
  to: string
  subject: string
  html: string
  text: string
}

/**
 * How mail leaves the API:
 * - `smtp`: an SMTP server such as Gmail with an app password (SMTP_USER + SMTP_PASS set)
 * - `resend`: POST to Resend's HTTP API (RESEND_API_KEY set)
 * - `console`: log recipient, subject and links (no key, local development)
 * - `memory`: keep messages in `outbox` for the e2e tests (NODE_ENV=test)
 */
export interface MailSettings {
  mode: 'smtp' | 'resend' | 'console' | 'memory'
  apiKey?: string
  smtp?: { host: string; port: number; user: string; pass: string }
  from: string
}

export const MAIL_SETTINGS = Symbol('MAIL_SETTINGS')
export const RESEND_URL = 'https://api.resend.com/emails'
const OUTBOX_LIMIT = 50

type MailConfig = Pick<AppConfig, 'NODE_ENV' | 'RESEND_API_KEY' | 'MAIL_FROM'> &
  Partial<Pick<AppConfig, 'SMTP_USER' | 'SMTP_PASS' | 'SMTP_HOST' | 'SMTP_PORT'>>

export function mailSettingsFromConfig(c: MailConfig): MailSettings {
  if (c.NODE_ENV === 'test') return { mode: 'memory', from: c.MAIL_FROM }
  if (c.SMTP_USER && c.SMTP_PASS) {
    const smtp = { host: c.SMTP_HOST ?? 'smtp.gmail.com', port: c.SMTP_PORT ?? 465, user: c.SMTP_USER, pass: c.SMTP_PASS }
    return { mode: 'smtp', smtp, from: c.MAIL_FROM }
  }
  if (c.RESEND_API_KEY) return { mode: 'resend', apiKey: c.RESEND_API_KEY, from: c.MAIL_FROM }
  return { mode: 'console', from: c.MAIL_FROM }
}

@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail')
  /** Last messages sent in `memory` mode, oldest first. */
  readonly outbox: MailMessage[] = []
  private transporter?: Transporter

  constructor(@Inject(MAIL_SETTINGS) private readonly settings: MailSettings) {}

  private smtpTransport(): Transporter {
    const s = this.settings.smtp!
    this.transporter ??= nodemailer.createTransport({
      host: s.host,
      port: s.port,
      secure: s.port === 465,
      auth: { user: s.user, pass: s.pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    })
    return this.transporter
  }

  /**
   * Sends one email. Never throws: a failed send is logged, so a mail outage cannot break
   * sign-up or leak whether an account exists. Callers need not await it: on Vercel the send is
   * registered with waitUntil, so the function stays alive after the response until the email is out
   * (a no-op everywhere else).
   */
  send(message: MailMessage): Promise<void> {
    const sending = this.deliver(message)
    waitUntil(sending)
    return sending
  }

  private async deliver(message: MailMessage): Promise<void> {
    try {
      if (this.settings.mode === 'memory') {
        this.outbox.push(message)
        if (this.outbox.length > OUTBOX_LIMIT) this.outbox.shift()
        return
      }
      if (this.settings.mode === 'console') {
        const links = message.text.match(/https?:\/\/\S+/g) ?? []
        this.logger.log(`[no mail provider] "${message.subject}" to ${message.to}${links.length ? ` → ${links.join(' ')}` : ''}`)
        return
      }
      if (this.settings.mode === 'smtp') {
        await this.smtpTransport().sendMail({ from: this.settings.from, to: message.to, subject: message.subject, html: message.html, text: message.text })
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
