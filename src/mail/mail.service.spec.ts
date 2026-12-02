import { Logger } from '@nestjs/common'
import { MailService, RESEND_URL, mailSettingsFromConfig } from './mail.service'
import { escapeHtml, passwordResetEmail, verifyEmailEmail } from './templates'

const message = { to: 'hina@mail.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Open http://localhost:5188/x?token=abc now' }

describe('mailSettingsFromConfig', () => {
  const from = 'Noctis <onboarding@resend.dev>'
  it('keeps mail in memory under test, even with a key', () => {
    expect(mailSettingsFromConfig({ NODE_ENV: 'test', RESEND_API_KEY: 're_x', MAIL_FROM: from }).mode).toBe('memory')
  })
  it('uses Resend when a key is set, the console otherwise', () => {
    expect(mailSettingsFromConfig({ NODE_ENV: 'production', RESEND_API_KEY: 're_x', MAIL_FROM: from })).toEqual({ mode: 'resend', apiKey: 're_x', from })
    expect(mailSettingsFromConfig({ NODE_ENV: 'development', RESEND_API_KEY: undefined, MAIL_FROM: from }).mode).toBe('console')
  })
})

describe('MailService', () => {
  let fetchSpy: jest.SpyInstance
  let errorSpy: jest.SpyInstance
  let logSpy: jest.SpyInstance

  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch')
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  it('memory: keeps messages in the outbox (bounded) without network calls', async () => {
    const mail = new MailService({ mode: 'memory', from: 'x' })
    for (let i = 0; i < 60; i++) await mail.send({ ...message, subject: `#${i}` })
    expect(mail.outbox).toHaveLength(50)
    expect(mail.outbox[49].subject).toBe('#59')
    expect(mail.lastTo('hina@mail.com')?.subject).toBe('#59')
    expect(mail.lastTo('nobody@mail.com')).toBeUndefined()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('console: logs recipient, subject and the link', async () => {
    await new MailService({ mode: 'console', from: 'x' }).send(message)
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('hina@mail.com'))
    expect(logSpy.mock.calls[0][0]).toContain('"Hello"')
    expect(logSpy.mock.calls[0][0]).toContain('http://localhost:5188/x?token=abc')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('resend: posts the message with the API key and sender', async () => {
    fetchSpy.mockResolvedValue(new Response('{"id":"1"}', { status: 200 }))
    await new MailService({ mode: 'resend', apiKey: 're_key', from: 'Noctis <a@b.pk>' }).send(message)
    const [url, init] = fetchSpy.mock.calls[0]
    expect(url).toBe(RESEND_URL)
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer re_key', 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body)).toEqual({ from: 'Noctis <a@b.pk>', to: ['hina@mail.com'], subject: 'Hello', html: '<p>Hi</p>', text: message.text })
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('resend: logs a refused send instead of throwing', async () => {
    fetchSpy.mockResolvedValue(new Response('{"message":"invalid from"}', { status: 422 }))
    await expect(new MailService({ mode: 'resend', apiKey: 'k', from: 'x' }).send(message)).resolves.toBeUndefined()
    expect(errorSpy.mock.calls[0][0]).toContain('422')
  })

  it('resend: logs a network failure instead of throwing', async () => {
    fetchSpy.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'))
    await expect(new MailService({ mode: 'resend', apiKey: 'k', from: 'x' }).send(message)).resolves.toBeUndefined()
    expect(errorSpy.mock.calls[0][0]).toContain('ENOTFOUND')
  })
})

describe('email templates', () => {
  it('render the link in both HTML (ember button) and plain text', () => {
    const url = 'http://localhost:5190/reset-password?token=abc'
    const mail = passwordResetEmail('Ayesha', url)
    expect(mail.subject).toMatch(/reset/i)
    expect(mail.html).toContain(`href="${url}"`)
    expect(mail.html).toContain('#ff7a1a')
    expect(mail.text).toContain(url)
    expect(mail.text).toContain('Hi Ayesha')
    expect(verifyEmailEmail('Hina', 'http://w/v?token=t').text).toContain('48 hours')
  })

  it('escape names so a shopper cannot inject HTML', () => {
    const mail = verifyEmailEmail('<img src=x onerror=alert(1)>', 'http://w/v?token=t&x="y"')
    expect(mail.html).not.toContain('<img')
    expect(mail.html).toContain('&lt;img')
    expect(mail.html).toContain('token=t&amp;x=&quot;y&quot;')
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
  })
})
