import { z } from 'zod'
import { paisaField } from './common'

/**
 * Editable website blocks, stored as SiteContent rows (key → JSON). The website and the API both fall back to
 * CONTENT_DEFAULTS when a row is missing or no longer matches its schema, so the site never breaks on bad data.
 */

const shortText = (max: number, label = 'This') =>
  z.string().trim().min(1, `${label} is required`).max(max, `At most ${max} characters`)

/** Where an announcement or button sends the shopper: a landing section id ("offers") or a site path ("/shop?…") */
const linkTarget = z
  .string()
  .trim()
  .max(200, 'At most 200 characters')
  .regex(/^(\/[^\s]*|[a-z][a-z0-9-]*)$/, 'Use a path like /shop or a section like offers')

export const announcementContentSchema = z.object({
  enabled: z.boolean(),
  messages: z
    .array(z.object({ text: shortText(120, 'Message'), target: linkTarget }))
    .min(1, 'Add at least one message')
    .max(6, 'At most 6 messages'),
})

export const heroContentSchema = z.object({
  /** Small pill above the headline, next to "New" */
  badge: shortText(70, 'Badge'),
  subtitle: shortText(320, 'Subtitle'),
})

export const dealOfWeekContentSchema = z.object({
  enabled: z.boolean(),
  /** Countdown end; null = the coming Sunday 23:59 (the old behaviour) */
  endsAt: z.iso.datetime({ offset: true, error: 'Pick an end date and time' }).nullable(),
  /** Percent shown on the card, e.g. 12 → "up to 12% off" */
  percentOff: z.number().int().min(1, '1 to 90').max(90, '1 to 90'),
})

export const testimonialSchema = z.object({
  name: shortText(60, 'Name'),
  role: shortText(80, 'Role'),
  product: shortText(80, 'Product'),
  rating: z.number().int().min(1).max(5),
  quote: z.string().trim().min(20, 'At least 20 characters').max(400, 'At most 400 characters'),
})
export const testimonialsContentSchema = z.object({
  items: z.array(testimonialSchema).min(1, 'Keep at least one testimonial').max(12, 'At most 12'),
})

export const shippingContentSchema = z
  .object({
    flatFee: paisaField,
    /** 0 = never free */
    freeOver: paisaField,
  })

export const CONTENT_SCHEMAS = {
  announcement: announcementContentSchema,
  hero: heroContentSchema,
  dealOfWeek: dealOfWeekContentSchema,
  testimonials: testimonialsContentSchema,
  shipping: shippingContentSchema,
} as const

export type ContentKey = keyof typeof CONTENT_SCHEMAS
export const CONTENT_KEYS = Object.keys(CONTENT_SCHEMAS) as ContentKey[]
export type ContentValue<K extends ContentKey> = z.output<(typeof CONTENT_SCHEMAS)[K]>
export type SiteContentMap = { [K in ContentKey]: ContentValue<K> }

export const CONTENT_LABELS: Record<ContentKey, string> = {
  announcement: 'Announcement bar',
  hero: 'Hero',
  dealOfWeek: 'Deal of the week',
  testimonials: 'Testimonials',
  shipping: 'Delivery fees',
}

/** Matches what the website showed before the content editor existed. */
export const CONTENT_DEFAULTS: SiteContentMap = {
  announcement: {
    enabled: true,
    messages: [
      { text: 'The Night Sale — up to 12% off until Sunday midnight', target: 'offers' },
      { text: 'Free 48h express delivery on orders over Rs 100,000', target: 'why' },
      { text: 'Cash on delivery across Pakistan: pay the rider when it arrives', target: 'products' },
      { text: 'Trade in your old laptop for up to Rs 207,200 credit', target: 'offers' },
    ],
  },
  hero: {
    badge: 'Studio 16 Graphite Edition — only at Elite IT Traders',
    subtitle:
      'Hand-picked laptops, desktops and displays from the world’s finest makers — tuned, tested and delivered in 48 hours. Gaming towers, 49″ OLEDs and featherweight ultrabooks, curated for people who notice the details.',
  },
  dealOfWeek: { enabled: true, endsAt: null, percentOff: 12 },
  testimonials: {
    items: [
      {
        name: 'Amara Okafor',
        role: 'Colourist, Lagos',
        product: 'MacBook Pro 16″ M4 Max',
        rating: 5,
        quote:
          'The machine arrived calibrated, with a printed Delta-E report in the box. I graded a feature on it the same week. Nobody else does that.',
      },
      {
        name: 'Daniel Reyes',
        role: 'Competitive FPS player',
        product: 'Razer Blade 16',
        rating: 5,
        quote:
          'Ordered at midnight, it was on my desk 31 hours later. Their team even re-pasted the CPU before shipping — temps are 7°C lower than my old one.',
      },
      {
        name: 'Hannah Lindqvist',
        role: 'CTO, Northwind Labs',
        product: 'ThinkPad X1 Carbon Gen 13',
        rating: 5,
        quote:
          'We rolled out forty units through their business desk. Imaged, asset-tagged and delivered per office. It felt like having an extra IT team.',
      },
      {
        name: 'Kenji Watanabe',
        role: 'Architect, Osaka',
        product: 'Noctis Studio 16',
        rating: 5,
        quote:
          'The Graphite Edition is the quietest 16-inch I have ever rendered on. The copper edge catches the light in a way photos do not show.',
      },
      {
        name: 'Priya Raman',
        role: 'Medical student',
        product: 'Surface Laptop 7',
        rating: 4,
        quote:
          'Student pricing plus the trade-in on my old laptop took almost Rs 112,000 off. Battery easily lasts a full hospital shift.',
      },
    ],
  },
  shipping: { flatFee: 500_00, freeOver: 100_000_00 },
}

/** Parse a stored row, falling back to the default when it is missing or broken. */
export function readContent<K extends ContentKey>(key: K, stored: unknown): ContentValue<K> {
  const parsed = CONTENT_SCHEMAS[key].safeParse(stored)
  return parsed.success ? (parsed.data as ContentValue<K>) : CONTENT_DEFAULTS[key]
}

export interface SiteContentEntry<K extends ContentKey = ContentKey> {
  key: K
  value: ContentValue<K>
  /** null when the default is in use (never saved) */
  updatedAt: string | null
}
