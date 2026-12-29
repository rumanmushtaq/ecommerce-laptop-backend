/** Order and return emails: same branded card as templates.ts, every one with the tracking link. */
import { formatPKR } from '../shared'
import type { ReturnStatus } from '../shared'
import { buttonRow, emailLayout, escapeHtml } from './templates'
import type { RenderedEmail } from './templates'

export interface OrderEmailItem {
  productName: string
  variantName: string
  quantity: number
  lineTotal: number
}

/** What every order email needs. Items and totals are only shown where they help (confirmation, cancellation). */
export interface OrderEmailData {
  number: string
  /** Name on the order (shipping name) */
  name: string
  /** `${WEB_ORIGIN}/track?number=…#phone=…` */
  trackUrl: string
  items: OrderEmailItem[]
  subtotal: number
  discount: number
  shippingFee: number
  total: number
  shipTo: { address: string; city: string; province: string }
}

interface OrderEmailParts {
  subject: string
  intro: string
  /** Extra short lines under the intro, e.g. "Courier: TCS" */
  facts?: [string, string][]
  /** Admin's message to the shopper */
  note?: string | null
  showItems?: boolean
  outro: string
}

const P = 'margin:0 0 12px'

function itemsHtml(o: OrderEmailData): string {
  const rows = o.items
    .map(
      (i) => `<tr>
              <td style="padding:6px 0;border-bottom:1px solid #26262f">${escapeHtml(i.productName)}<br><span style="color:#9a98a3;font-size:13px">${escapeHtml(i.variantName)} × ${i.quantity}</span></td>
              <td style="padding:6px 0;border-bottom:1px solid #26262f" align="right">${escapeHtml(formatPKR(i.lineTotal))}</td>
            </tr>`,
    )
    .join('\n')
  const total = (label: string, value: string, strong = false) =>
    `<tr><td style="padding:4px 0;${strong ? 'font-weight:bold;color:#e8e6e3' : 'color:#9a98a3'}">${label}</td><td style="padding:4px 0;${strong ? 'font-weight:bold;color:#ff7a1a' : 'color:#9a98a3'}" align="right">${escapeHtml(value)}</td></tr>`
  return `        <tr><td style="padding:0 32px 20px;font-size:14px;line-height:20px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            ${rows}
            ${total('Subtotal', formatPKR(o.subtotal))}
            ${o.discount > 0 ? total('Discount', `-${formatPKR(o.discount)}`) : ''}
            ${total('Delivery', o.shippingFee === 0 ? 'Free' : formatPKR(o.shippingFee))}
            ${total('Total (cash on delivery)', formatPKR(o.total), true)}
          </table>
          <p style="margin:12px 0 0;color:#9a98a3;font-size:13px">Delivering to ${escapeHtml(`${o.shipTo.address}, ${o.shipTo.city}, ${o.shipTo.province}`)}</p>
        </td></tr>`
}

function itemsText(o: OrderEmailData): string {
  const lines = o.items.map((i) => `- ${i.productName} (${i.variantName}) × ${i.quantity}: ${formatPKR(i.lineTotal)}`)
  lines.push(`Subtotal: ${formatPKR(o.subtotal)}`)
  if (o.discount > 0) lines.push(`Discount: -${formatPKR(o.discount)}`)
  lines.push(`Delivery: ${o.shippingFee === 0 ? 'Free' : formatPKR(o.shippingFee)}`)
  lines.push(`Total (cash on delivery): ${formatPKR(o.total)}`)
  lines.push(`Delivering to: ${o.shipTo.address}, ${o.shipTo.city}, ${o.shipTo.province}`)
  return lines.join('\n')
}

function orderEmail(o: Pick<OrderEmailData, 'name' | 'trackUrl'> & Partial<OrderEmailData>, parts: OrderEmailParts): RenderedEmail {
  const url = escapeHtml(o.trackUrl)
  const facts = parts.facts ?? []
  const factsHtml = facts.map(([k, v]) => `<p style="margin:0 0 6px"><span style="color:#9a98a3">${escapeHtml(k)}:</span> <strong>${escapeHtml(v)}</strong></p>`).join('')
  const noteHtml = parts.note ? `<p style="margin:12px 0 0;padding:12px;background:#1d1d26;border-radius:8px">${escapeHtml(parts.note)}</p>` : ''
  const showItems = parts.showItems && o.items && o.items.length > 0
  const html = emailLayout(
    parts.subject,
    `        <tr><td style="padding:20px 32px ${facts.length || parts.note ? '16px' : '8px'};font-size:16px;line-height:24px">
          <p style="${P}">Hi ${escapeHtml(o.name)},</p>
          <p style="margin:0 0 ${facts.length ? '12px' : '0'}">${escapeHtml(parts.intro)}</p>
          ${factsHtml}${noteHtml}
        </td></tr>
${showItems ? itemsHtml(o as OrderEmailData) : ''}
${buttonRow('Track your order', o.trackUrl)}
        <tr><td style="padding:24px 32px 0;font-size:13px;line-height:20px;color:#9a98a3">
          <p style="${P}">${escapeHtml(parts.outro)}</p>
          <p style="margin:0;word-break:break-all">Button not working? Paste this link into your browser:<br><a href="${url}" style="color:#ff7a1a">${url}</a></p>
        </td></tr>`,
  )
  const text = [
    `Hi ${o.name},`,
    parts.intro,
    ...(facts.length ? [facts.map(([k, v]) => `${k}: ${v}`).join('\n')] : []),
    ...(parts.note ? [`Message from Elite IT Traders: ${parts.note}`] : []),
    ...(showItems ? [itemsText(o as OrderEmailData)] : []),
    `Track your order: ${o.trackUrl}`,
    parts.outro,
    'Elite IT Traders',
  ].join('\n\n')
  return { subject: parts.subject, html, text }
}

export function orderPlacedEmail(o: OrderEmailData): RenderedEmail {
  return orderEmail(o, {
    subject: `Order ${o.number} placed — thank you!`,
    intro: `Thanks for shopping with Elite IT Traders. We have received order ${o.number} and will call or message you to confirm it soon. You pay in cash when it arrives.`,
    showItems: true,
    outro: 'Keep this email: the tracking link works without signing in.',
  })
}

export type OrderEmailStatus = 'CONFIRMED' | 'SHIPPED' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED'

export function orderStatusEmail(
  status: OrderEmailStatus,
  o: OrderEmailData,
  extra: { courier?: string | null; trackingNumber?: string | null; note?: string | null } = {},
): RenderedEmail {
  const n = o.number
  switch (status) {
    case 'CONFIRMED':
      return orderEmail(o, {
        subject: `Order ${n} confirmed`,
        intro: `Good news: order ${n} is confirmed. We are getting it ready to ship.`,
        note: extra.note,
        outro: 'We will email you again when it ships.',
      })
    case 'SHIPPED':
      return orderEmail(o, {
        subject: `Order ${n} has shipped`,
        intro: `Order ${n} is on its way.`,
        facts: [
          ['Courier', extra.courier ?? '—'],
          ['Tracking number', extra.trackingNumber ?? '—'],
        ],
        note: extra.note,
        outro: `Please keep ${formatPKR(o.total)} in cash ready for the rider.`,
      })
    case 'OUT_FOR_DELIVERY':
      return orderEmail(o, {
        subject: `Order ${n} is out for delivery`,
        intro: `The rider is bringing order ${n} to you today.`,
        note: extra.note,
        outro: `Please keep ${formatPKR(o.total)} in cash ready and your phone nearby.`,
      })
    case 'DELIVERED':
      return orderEmail(o, {
        subject: `Order ${n} delivered`,
        intro: `Order ${n} has been delivered. We hope you love it!`,
        note: extra.note,
        outro: 'Something not right? You can ask for a return from the tracking page within 30 days.',
      })
    case 'CANCELLED':
      return orderEmail(o, {
        subject: `Order ${n} cancelled`,
        intro: `Order ${n} has been cancelled. You have not been charged.`,
        note: extra.note,
        showItems: true,
        outro: 'Questions? Just reply to this email.',
      })
  }
}

export type ReturnEmailStep = Extract<ReturnStatus, 'APPROVED' | 'REJECTED' | 'RECEIVED' | 'REFUNDED'>

export function returnUpdateEmail(
  step: ReturnEmailStep,
  o: Pick<OrderEmailData, 'number' | 'name' | 'trackUrl'>,
  extra: { amount?: number; note?: string | null } = {},
): RenderedEmail {
  const n = o.number
  switch (step) {
    case 'APPROVED':
      return orderEmail(o, {
        subject: `Return for order ${n} approved`,
        intro: `Your return request for order ${n} is approved. We will arrange the pickup, or tell you where to send the items.`,
        note: extra.note,
        outro: 'Please pack the items with all their accessories.',
      })
    case 'REJECTED':
      return orderEmail(o, {
        subject: `Return for order ${n} not accepted`,
        intro: `We are sorry: we could not accept the return request for order ${n}.`,
        note: extra.note,
        outro: 'Questions? Just reply to this email.',
      })
    case 'RECEIVED':
      return orderEmail(o, {
        subject: `We received your return for order ${n}`,
        intro: `The returned items from order ${n} have reached us. We will send your refund shortly.`,
        note: extra.note,
        outro: 'You will get one more email once the refund is sent.',
      })
    case 'REFUNDED':
      return orderEmail(o, {
        subject: `Refund sent for order ${n}`,
        intro: `We have refunded ${formatPKR(extra.amount ?? 0)} for your return from order ${n}.`,
        facts: [['Refund', formatPKR(extra.amount ?? 0)]],
        note: extra.note,
        outro: 'Thank you for shopping with Elite IT Traders.',
      })
  }
}
