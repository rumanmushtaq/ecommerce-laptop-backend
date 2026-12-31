import { z } from 'zod'
import { imageRefSchema, paisaField } from './common'

/**
 * Editable website blocks, stored as SiteContent rows (key → JSON). The website and the API both fall back to
 * CONTENT_DEFAULTS when a row is missing or no longer matches its schema, so the site never breaks on bad data.
 */

const shortText = (max: number, label = 'This') =>
  z.string().trim().min(1, `${label} is required`).max(max, `At most ${max} characters`)

/** Where a button sends the shopper: a landing section id ("offers") or a site path ("/shop?…") */
const linkTarget = z
  .string()
  .trim()
  .max(200, 'At most 200 characters')
  .regex(/^(\/[^\s]*|[a-z][a-z0-9-]*)$/, 'Use a path like /shop or a section like offers')

/** An announcement may also be plain text (empty) or a phone number to call (tel:+92…) */
const announcementTarget = z
  .string()
  .trim()
  .max(200, 'At most 200 characters')
  .regex(/^(|tel:\+?[0-9-]{5,20}|\/[^\s]*|[a-z][a-z0-9-]*)$/, 'Use /shop, offers or tel:+923001234567, or leave it empty')

export const MAX_ANNOUNCEMENTS = 10
export const announcementContentSchema = z.object({
  enabled: z.boolean(),
  /** Bar colour; the text turns black or white by itself, whichever is easier to read */
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i, 'Pick a colour like #F9D648')
    .default('#f9d648'),
  speed: z.enum(['slow', 'normal', 'fast']).default('normal'),
  messages: z
    .array(z.object({ text: shortText(120, 'Message'), target: announcementTarget }))
    .min(1, 'Add at least one message')
    .max(MAX_ANNOUNCEMENTS, `At most ${MAX_ANNOUNCEMENTS} messages`),
})

/** Text that may be left empty */
const blankText = (max: number) => z.string().trim().max(max, `At most ${max} characters`)
/** An uploaded picture, or a link to one */
const slideImage = z.object(imageRefSchema.shape, 'Add a picture').refine((i) => /^(https?:\/\/|\/)\S+$/i.test(i.url), { path: ['url'], message: 'Use a link that starts with https://' })

export const MAX_SLIDES = 8
export const slideSchema = z
  .object({
    /** Off = kept in the admin, not shown on the website */
    visible: z.boolean(),
    image: slideImage,
    /** Tall picture for phones; null = the wide one is cropped */
    phoneImage: slideImage.nullable(),
    /** Colour of the text: light on a dark picture, dark on a light one */
    tone: z.enum(['light', 'dark']),
    label: blankText(40),
    title: blankText(40),
    /** Second headline line, in the brand colour */
    accent: blankText(40),
    text: blankText(140),
    button: blankText(30),
    /** Where the button goes; without a button the whole picture is the link. Empty = no link */
    target: z.union([z.literal(''), linkTarget]),
    button2: blankText(30),
    target2: z.union([z.literal(''), linkTarget]),
  })
  .superRefine((s, ctx) => {
    if (s.button && !s.target) ctx.addIssue({ code: 'custom', path: ['target'], message: 'Say where this button goes' })
    if (s.button2 && !s.target2) ctx.addIssue({ code: 'custom', path: ['target2'], message: 'Say where this button goes' })
  })
export type SlideContent = z.output<typeof slideSchema>

export const sliderContentSchema = z.object({
  enabled: z.boolean(),
  /** How long each slide stays */
  seconds: z.number().int('Whole seconds only').min(3, '3 to 20').max(20, '3 to 20'),
  slides: z.array(slideSchema).min(1, 'Keep at least one slide').max(MAX_SLIDES, `At most ${MAX_SLIDES} slides`),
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

const googleLink = z
  .string()
  .trim()
  .max(500, 'At most 500 characters')
  .regex(/^https:\/\/([a-z0-9-]+\.)*(google\.com|goo\.gl|g\.page|g\.co)\/\S+$/i, 'Paste a Google link that starts with https://')

export const MAX_GOOGLE_REVIEWS = 20
/** The shop's Google reviews and map, copied from its Google Maps page */
export const googleReviewsContentSchema = z.object({
  enabled: z.boolean(),
  /** As Google shows it, e.g. "4.9" */
  rating: z.string().trim().regex(/^([1-4](\.\d)?|5(\.0)?)$/, 'Like 4.9'),
  /** How many reviews Google shows */
  total: z.number({ error: 'Enter a number' }).int().min(0, '0 or more').max(1_000_000, 'Too many'),
  /** Also finds the shop on the map, so both must match Google */
  name: shortText(80, 'Shop name'),
  address: shortText(200, 'Address'),
  phone: blankText(30),
  hours: blankText(80),
  mapsUrl: googleLink,
  /** Opens Google's "Write a review" window */
  reviewUrl: googleLink,
  items: z
    .array(z.object({ name: shortText(60, 'Name'), rating: z.number().int().min(1).max(5), when: blankText(30), text: blankText(1200) }))
    .max(MAX_GOOGLE_REVIEWS, `At most ${MAX_GOOGLE_REVIEWS} reviews`),
})

export const shippingContentSchema = z
  .object({
    flatFee: paisaField,
    /** 0 = never free */
    freeOver: paisaField,
  })

export const CONTENT_SCHEMAS = {
  announcement: announcementContentSchema,
  slider: sliderContentSchema,
  hero: heroContentSchema,
  dealOfWeek: dealOfWeekContentSchema,
  testimonials: testimonialsContentSchema,
  googleReviews: googleReviewsContentSchema,
  shipping: shippingContentSchema,
} as const

export type ContentKey = keyof typeof CONTENT_SCHEMAS
export const CONTENT_KEYS = Object.keys(CONTENT_SCHEMAS) as ContentKey[]
export type ContentValue<K extends ContentKey> = z.output<(typeof CONTENT_SCHEMAS)[K]>
export type SiteContentMap = { [K in ContentKey]: ContentValue<K> }

export const CONTENT_LABELS: Record<ContentKey, string> = {
  announcement: 'Announcement bar',
  slider: 'Slider',
  hero: 'Hero',
  dealOfWeek: 'Deal of the week',
  testimonials: 'Testimonials',
  googleReviews: 'Google reviews and map',
  shipping: 'Delivery fees',
}

/** What the website shows until a block is saved. The starter slides are files in the storefront's public/slides. */
export const CONTENT_DEFAULTS: SiteContentMap = {
  announcement: {
    enabled: true,
    color: '#f9d648',
    speed: 'normal',
    messages: [
      { text: 'The Night Sale — up to 12% off until Sunday midnight', target: 'offers' },
      { text: 'Free 48h express delivery on orders over Rs 100,000', target: 'why' },
      { text: 'Cash on delivery across Pakistan: pay the rider when it arrives', target: 'products' },
      { text: 'Trade in your old laptop for up to Rs 207,200 credit', target: 'offers' },
    ],
  },
  slider: {
    enabled: true,
    seconds: 6,
    slides: [
      {
        visible: true,
        image: { url: '/slides/laptops.webp' },
        phoneImage: { url: '/slides/laptops-phone.webp' },
        tone: 'light',
        label: 'Laptops',
        title: 'Made for work.',
        accent: 'Ready for more.',
        text: 'Tested, set up and delivered across Pakistan. Pay when it arrives.',
        button: 'Shop laptops',
        target: '/shop/laptops',
        button2: 'See all products',
        target2: '/shop',
      },
      {
        visible: true,
        image: { url: '/slides/audio.webp' },
        phoneImage: { url: '/slides/audio-phone.webp' },
        tone: 'dark',
        label: 'Audio',
        title: 'Hear every',
        accent: 'detail.',
        text: 'Headphones, speakers and microphones for home, work and the road.',
        button: 'Shop audio',
        target: '/shop/audio',
        button2: '',
        target2: '',
      },
      {
        visible: true,
        image: { url: '/slides/desk.webp' },
        phoneImage: { url: '/slides/desk-phone.webp' },
        tone: 'light',
        label: 'Computer & gaming gear',
        title: 'Your desk,',
        accent: 'upgraded.',
        text: 'Keyboards, mice and accessories that make every hour easier.',
        button: 'Shop gear',
        target: '/shop/computer-gaming-gear',
        button2: 'See deals',
        target2: 'offers',
      },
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
  googleReviews: {
    enabled: true,
    rating: '5.0',
    total: 2,
    name: 'ELITE IT TRADERS',
    address: '1st Floor, Daud Plaza, Hall Rd, Gujjar Gali Garhi Shahu, Lahore, 54000',
    phone: '+92 334 4442438',
    hours: '',
    mapsUrl: 'https://maps.app.goo.gl/9U11W8LdvCQ4ZWDf6',
    reviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJXSG1OgAbGTkR5_QTNZOHu4s',
    items: [
      { name: 'Zia Aslam (MIAN G)', rating: 5, when: 'December 2026', text: 'Quality products and good price ❤️' },
      { name: 'M Nadeem', rating: 5, when: 'April 2026', text: '' },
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
