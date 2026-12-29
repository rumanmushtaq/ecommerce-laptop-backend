/** Branded transactional emails: dark card, ember button, plus a plain-text version. */

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

interface ActionEmail {
  subject: string
  greetingName: string
  intro: string
  buttonLabel: string
  url: string
  outro: string
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** The branded card around an email's rows (`<tr>…</tr>` HTML, already escaped). */
export function emailLayout(title: string, rows: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#0b0b0f;font-family:Helvetica,Arial,sans-serif;color:#e8e6e3">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0b0f;padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#15151c;border:1px solid #26262f;border-radius:12px">
        <tr><td style="padding:28px 32px 0;font-size:20px;font-weight:bold;letter-spacing:2px;color:#f0b429">ELITE IT TRADERS</td></tr>
${rows}
        <tr><td style="padding:24px 32px 28px;font-size:12px;color:#5f5d68">Elite IT Traders · Premium laptops, Pakistan</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`
}

/** The ember call-to-action button row. */
export function buttonRow(label: string, url: string): string {
  return `        <tr><td style="padding:0 32px" align="left">
          <a href="${escapeHtml(url)}" style="display:inline-block;background:#ff7a1a;color:#0b0b0f;font-weight:bold;font-size:15px;text-decoration:none;padding:12px 24px;border-radius:8px">${escapeHtml(label)}</a>
        </td></tr>`
}

function actionEmail(e: ActionEmail): RenderedEmail {
  const name = escapeHtml(e.greetingName)
  const url = escapeHtml(e.url)
  const html = emailLayout(
    e.subject,
    `        <tr><td style="padding:20px 32px 0;font-size:16px;line-height:24px">
          <p style="margin:0 0 12px">Hi ${name},</p>
          <p style="margin:0 0 24px">${escapeHtml(e.intro)}</p>
        </td></tr>
${buttonRow(e.buttonLabel, e.url)}
        <tr><td style="padding:24px 32px 0;font-size:13px;line-height:20px;color:#9a98a3">
          <p style="margin:0 0 12px">${escapeHtml(e.outro)}</p>
          <p style="margin:0;word-break:break-all">Button not working? Paste this link into your browser:<br><a href="${url}" style="color:#ff7a1a">${url}</a></p>
        </td></tr>`,
  )
  const text = `Hi ${e.greetingName},\n\n${e.intro}\n\n${e.buttonLabel}: ${e.url}\n\n${e.outro}\n\nElite IT Traders`
  return { subject: e.subject, html, text }
}

export function passwordResetEmail(name: string, url: string): RenderedEmail {
  return actionEmail({
    subject: 'Reset your Elite IT Traders password',
    greetingName: name,
    intro: 'We received a request to reset your password. The link below works once and expires in 30 minutes.',
    buttonLabel: 'Reset password',
    url,
    outro: 'If you did not ask for this, you can ignore this email. Your password stays the same.',
  })
}

export function verifyEmailEmail(name: string, url: string): RenderedEmail {
  return actionEmail({
    subject: 'Confirm your email for Elite IT Traders',
    greetingName: name,
    intro: 'Welcome to Elite IT Traders! Please confirm your email address. The link below expires in 48 hours.',
    buttonLabel: 'Confirm email',
    url,
    outro: 'If you did not create a Elite IT Traders account, you can ignore this email.',
  })
}
