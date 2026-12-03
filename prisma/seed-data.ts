/**
 * Pure helpers that turn the landing page catalog (apps/web/src/data/catalog.ts)
 * into rows for the database seed. No database access here, so it is easy to test.
 */
import { toPaisa } from '../src/shared'

// ---------- Catalog shape (structural copy, so this file does not pull in the web app's types) ----------

export type CatalogCategory =
  | 'gaming'
  | 'business'
  | 'creative'
  | 'everyday'
  | 'ultrabook'
  | 'desktop'
  | 'monitor'
  | 'accessory'

export interface CatalogProduct {
  id: string
  brand: string
  name: string
  category: CatalogCategory
  blurb: string
  price: number
  compareAt?: number
  rating: number
  reviews: number
  badge?: string
  image: string
  specs: { label: string; value: string }[]
  stock?: number
  model?: string
  variant: string
  finishes: { name: string; color: string }[]
}

// ---------- Money ----------

/** Rupees per US dollar used to price the seeded catalog. */
export const USD_TO_PKR = 280

/** USD → paisa at Rs 280, rounded to the nearest Rs 100. 2199 → 61_570_000 (Rs 615,700). */
export function usdToPaisa(usd: number): number {
  return toPaisa(Math.round((usd * USD_TO_PKR) / 100) * 100)
}

/** Seeded cost price: 85% of the selling price, rounded to the nearest Rs 100. */
export function costFromPrice(pricePaisa: number): number {
  return Math.round((pricePaisa * 0.85) / 10_000) * 10_000
}

// ---------- Category tree ----------

export interface SeedSubcategory {
  name: string
  slug: string
  sortOrder: number
}

export interface SeedCategory {
  name: string
  slug: string
  sortOrder: number
  subcategories: SeedSubcategory[]
}

export const CATEGORY_TREE: SeedCategory[] = [
  {
    name: 'Laptops',
    slug: 'laptops',
    sortOrder: 0,
    subcategories: [
      { name: 'Gaming', slug: 'gaming', sortOrder: 0 },
      { name: 'Business', slug: 'business', sortOrder: 1 },
      { name: 'Creative Pro', slug: 'creative-pro', sortOrder: 2 },
      { name: 'Everyday', slug: 'everyday', sortOrder: 3 },
      { name: 'Ultrabooks', slug: 'ultrabooks', sortOrder: 4 },
    ],
  },
  { name: 'Desktops', slug: 'desktops', sortOrder: 1, subcategories: [{ name: 'Desktop PCs', slug: 'desktop-pcs', sortOrder: 0 }] },
  { name: 'Monitors', slug: 'monitors', sortOrder: 2, subcategories: [{ name: 'Monitors', slug: 'monitors', sortOrder: 0 }] },
  {
    name: 'Accessories',
    slug: 'accessories',
    sortOrder: 3,
    subcategories: [{ name: 'Accessories', slug: 'accessories', sortOrder: 0 }],
  },
]

const CATEGORY_MAP: Record<CatalogCategory, { category: string; subcategory: string }> = {
  gaming: { category: 'laptops', subcategory: 'gaming' },
  business: { category: 'laptops', subcategory: 'business' },
  creative: { category: 'laptops', subcategory: 'creative-pro' },
  everyday: { category: 'laptops', subcategory: 'everyday' },
  ultrabook: { category: 'laptops', subcategory: 'ultrabooks' },
  desktop: { category: 'desktops', subcategory: 'desktop-pcs' },
  monitor: { category: 'monitors', subcategory: 'monitors' },
  accessory: { category: 'accessories', subcategory: 'accessories' },
}

/** Catalog category → { category slug, subcategory slug }. */
export function mapCategory(c: CatalogCategory): { category: string; subcategory: string } {
  const hit = CATEGORY_MAP[c]
  if (!hit) throw new Error(`Unknown catalog category: ${c}`)
  return hit
}

// ---------- Attributes ----------

type Parse = 'size' | 'number'

interface AttributeDef {
  name: string
  unit?: string
  /** How to read numberValue from the text value: 'size' = GB/TB in GB, 'number' = leading number */
  parse?: Parse
}

/**
 * Every attribute key with its display name, unit and order. Order here is the
 * sortOrder within a category.
 */
const ATTRIBUTE_DEFS: Record<string, AttributeDef> = {
  processor: { name: 'Processor' },
  graphics: { name: 'Graphics' },
  memory: { name: 'Memory', unit: 'GB', parse: 'size' },
  storage: { name: 'Storage', unit: 'GB', parse: 'size' },
  display: { name: 'Display' },
  panel: { name: 'Panel' },
  resolution: { name: 'Resolution' },
  refresh_rate: { name: 'Refresh rate', unit: 'Hz', parse: 'number' },
  response_time: { name: 'Response time', unit: 'ms', parse: 'number' },
  hdr: { name: 'HDR' },
  brightness: { name: 'Brightness', unit: 'nits', parse: 'number' },
  color_gamut: { name: 'Colour gamut' },
  camera: { name: 'Camera' },
  cooling: { name: 'Cooling' },
  security: { name: 'Security' },
  form_factor: { name: 'Form factor' },
  switches: { name: 'Switches' },
  layout: { name: 'Layout' },
  sensor: { name: 'Sensor' },
  buttons: { name: 'Buttons' },
  noise_cancelling: { name: 'Noise cancelling' },
  codec: { name: 'Codec' },
  capacity: { name: 'Capacity', unit: 'GB', parse: 'size' },
  speed: { name: 'Speed', unit: 'MB/s', parse: 'number' },
  interface: { name: 'Interface' },
  charging: { name: 'Charging', unit: 'W', parse: 'number' },
  display_support: { name: 'Display support' },
  connectivity: { name: 'Connectivity' },
  ports: { name: 'Ports' },
  battery: { name: 'Battery' },
  weight: { name: 'Weight', unit: 'g', parse: 'number' },
  drop_rating: { name: 'Drop rating' },
}

const ATTRIBUTE_ORDER = Object.keys(ATTRIBUTE_DEFS)

/** Catalog spec label → attribute key. Label variants (CPU/Chip, Port/Ports) share one key. */
const LABEL_TO_KEY: Record<string, string> = {
  CPU: 'processor',
  Chip: 'processor',
  GPU: 'graphics',
  // "Memory" holds "32GB · 2TB" and is split into memory + storage (see splitSpec)
  Memory: 'memory',
  Display: 'display',
  Panel: 'panel',
  Resolution: 'resolution',
  Refresh: 'refresh_rate',
  Response: 'response_time',
  HDR: 'hdr',
  Brightness: 'brightness',
  Colour: 'color_gamut',
  Color: 'color_gamut',
  Camera: 'camera',
  Cooling: 'cooling',
  Security: 'security',
  Form: 'form_factor',
  Switches: 'switches',
  Layout: 'layout',
  Sensor: 'sensor',
  Buttons: 'buttons',
  ANC: 'noise_cancelling',
  Codec: 'codec',
  Capacity: 'capacity',
  Speed: 'speed',
  Interface: 'interface',
  Charging: 'charging',
  Displays: 'display_support',
  Connect: 'connectivity',
  Port: 'ports',
  Ports: 'ports',
  Battery: 'battery',
  Weight: 'weight',
  Drop: 'drop_rating',
}

export function specToAttributeKey(label: string): string {
  const key = LABEL_TO_KEY[label.trim()]
  if (!key) throw new Error(`No attribute key for spec label "${label}" — add it to LABEL_TO_KEY`)
  return key
}

function parseSizeGB(value: string): number | null {
  const m = value.replace(/,/g, '').match(/([\d.]+)\s*(TB|GB)/i)
  if (!m) return null
  const n = parseFloat(m[1])
  return m[2].toUpperCase() === 'TB' ? n * 1024 : n
}

function parseLeadingNumber(value: string): number | null {
  const m = value.replace(/,/g, '').match(/[\d.]+/)
  return m ? parseFloat(m[0]) : null
}

function numberFor(key: string, value: string): number | null {
  const parse = ATTRIBUTE_DEFS[key]?.parse
  if (parse === 'size') return parseSizeGB(value)
  if (parse === 'number') return parseLeadingNumber(value)
  return null
}

export interface SeedAttributeValue {
  key: string
  value: string
  numberValue: number | null
}

/** One catalog spec → one or more attribute values ("Memory: 32GB · 2TB" → memory + storage). */
function splitSpec(label: string, value: string): { key: string; value: string }[] {
  const key = specToAttributeKey(label)
  if (key === 'memory') {
    const [memory, storage] = value.split('·').map((s) => s.trim())
    const out = [{ key: 'memory', value: memory }]
    if (storage) out.push({ key: 'storage', value: storage })
    return out
  }
  return [{ key, value: value.trim() }]
}

export function productAttributeValues(p: CatalogProduct): SeedAttributeValue[] {
  return p.specs
    .flatMap((s) => splitSpec(s.label, s.value))
    .map((v) => ({ ...v, numberValue: numberFor(v.key, v.value) }))
}

export interface SeedAttribute {
  categorySlug: string
  key: string
  name: string
  type: 'TEXT' | 'SELECT'
  unit: string | null
  options: string[]
  filterable: boolean
  sortOrder: number
}

/**
 * Category-level attributes from the specs actually used in that category.
 * SELECT (with the distinct values as options) when values repeat across products, TEXT otherwise.
 */
export function buildAttributes(products: CatalogProduct[]): SeedAttribute[] {
  // categorySlug -> key -> all values seen
  const seen = new Map<string, Map<string, string[]>>()
  for (const p of products) {
    const { category } = mapCategory(p.category)
    const byKey = seen.get(category) ?? new Map<string, string[]>()
    seen.set(category, byKey)
    for (const v of productAttributeValues(p)) {
      byKey.set(v.key, [...(byKey.get(v.key) ?? []), v.value])
    }
  }

  const out: SeedAttribute[] = []
  for (const c of CATEGORY_TREE) {
    const byKey = seen.get(c.slug)
    if (!byKey) continue
    const keys = [...byKey.keys()].sort((a, b) => ATTRIBUTE_ORDER.indexOf(a) - ATTRIBUTE_ORDER.indexOf(b))
    keys.forEach((key, i) => {
      const values = byKey.get(key)!
      const distinct = [...new Set(values)]
      const repeats = distinct.length < values.length
      const def = ATTRIBUTE_DEFS[key]
      const options = repeats ? sortOptions(key, distinct) : []
      out.push({
        categorySlug: c.slug,
        key,
        name: def.name,
        type: repeats ? 'SELECT' : 'TEXT',
        unit: def.unit ?? null,
        options,
        filterable: repeats,
        sortOrder: i,
      })
    })
  }
  return out
}

function sortOptions(key: string, values: string[]): string[] {
  return [...values].sort((a, b) => {
    const na = numberFor(key, a)
    const nb = numberFor(key, b)
    if (na !== null && nb !== null && na !== nb) return na - nb
    return a.localeCompare(b)
  })
}

// ---------- Brands ----------

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
}

export function buildBrands(products: CatalogProduct[]): { name: string; slug: string }[] {
  const names = [...new Set(products.map((p) => p.brand))]
  return names.map((name) => ({ name, slug: slugify(name) }))
}

// ---------- Products ----------

export interface SeedVariant {
  sku: string
  name: string
  options: { color: string; memory?: string; storage?: string }
  price: number
  compareAtPrice: number | null
  costPrice: number
  stock: number
  lowStockAt: number
}

export interface SeedProduct {
  brand: string
  categorySlug: string
  subcategorySlug: string
  slug: string
  name: string
  blurb: string
  badge: string | null
  rating: number
  reviewCount: number
  model3d: string
  variant3d: string
  status: 'ACTIVE'
  featured: boolean
  imageUrl: string
  attributes: SeedAttributeValue[]
  variants: SeedVariant[]
}

export const DEFAULT_STOCK = 12
export const LOW_STOCK_AT = 3

export function buildSeedProducts(products: CatalogProduct[]): SeedProduct[] {
  return products.map((p) => {
    const { category, subcategory } = mapCategory(p.category)
    const price = usdToPaisa(p.price)
    const memorySpec = p.specs.find((s) => s.label === 'Memory')?.value
    const [memory, storage] = memorySpec ? memorySpec.split('·').map((s) => s.trim()) : []
    const color = p.finishes[0]?.name ?? 'Standard'

    const options: SeedVariant['options'] = { color }
    if (memory) options.memory = memory
    if (storage) options.storage = storage

    return {
      brand: p.brand,
      categorySlug: category,
      subcategorySlug: subcategory,
      slug: p.id,
      name: p.name,
      blurb: p.blurb,
      badge: p.badge ?? null,
      rating: p.rating,
      reviewCount: p.reviews,
      model3d: p.model ?? 'laptop',
      variant3d: p.variant,
      status: 'ACTIVE' as const,
      featured: Boolean(p.badge),
      imageUrl: p.image,
      attributes: productAttributeValues(p),
      variants: [
        {
          sku: `NX-${p.id.toUpperCase()}`,
          name: memorySpec ? `${color} · ${memorySpec}` : color,
          options,
          price,
          compareAtPrice: p.compareAt ? usdToPaisa(p.compareAt) : null,
          costPrice: costFromPrice(price),
          stock: p.stock ?? DEFAULT_STOCK,
          lowStockAt: LOW_STOCK_AT,
        },
      ],
    }
  })
}

// ---------- Expenses, discount codes and site content ----------

/** Expense categories from docs/money-content-contract.md, coloured from the ember palette in the website's globals.css. */
export const EXPENSE_CATEGORIES: { name: string; color: string }[] = [
  { name: 'Rent', color: '#ff7a1a' }, // ember
  { name: 'Salaries', color: '#ffb27a' }, // ember-soft
  { name: 'Utilities', color: '#ffb35c' }, // peach
  { name: 'Marketing', color: '#f59e0b' }, // volt
  { name: 'Delivery & courier', color: '#ff4d1f' }, // plasma
  { name: 'Packaging', color: '#e8590c' },
  { name: 'Software', color: '#7c8cff' },
  { name: 'Other', color: '#a3a3a8' }, // mist
]

type SeedPaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'JAZZCASH' | 'EASYPAISA' | 'OTHER'

/**
 * Sample expenses, added only while the Expense table is empty. `monthsAgo` 0 = the current Karachi month; the day
 * is clamped to today in the current month so nothing lands in the future. Money in paisa.
 */
export const SAMPLE_EXPENSES: {
  category: string
  title: string
  amount: number
  monthsAgo: number
  day: number
  paymentMethod: SeedPaymentMethod
  vendor?: string
}[] = [
  { category: 'Rent', title: 'Shop rent', amount: 150_000_00, monthsAgo: 1, day: 1, paymentMethod: 'BANK_TRANSFER', vendor: 'Gulberg Plaza' },
  { category: 'Salaries', title: 'Staff salaries', amount: 220_000_00, monthsAgo: 1, day: 28, paymentMethod: 'BANK_TRANSFER' },
  { category: 'Utilities', title: 'Electricity bill', amount: 38_500_00, monthsAgo: 1, day: 12, paymentMethod: 'JAZZCASH', vendor: 'LESCO' },
  { category: 'Marketing', title: 'Instagram ads', amount: 25_000_00, monthsAgo: 1, day: 5, paymentMethod: 'CARD', vendor: 'Meta' },
  { category: 'Delivery & courier', title: 'TCS monthly invoice', amount: 18_750_00, monthsAgo: 1, day: 30, paymentMethod: 'BANK_TRANSFER', vendor: 'TCS' },
  { category: 'Packaging', title: 'Boxes and bubble wrap', amount: 9_200_00, monthsAgo: 0, day: 2, paymentMethod: 'CASH', vendor: 'Hall Road packers' },
  { category: 'Software', title: 'Domain and hosting', amount: 6_500_00, monthsAgo: 0, day: 1, paymentMethod: 'CARD' },
]

/** Monthly expenses that add themselves (added only while the RecurringExpense table is empty). */
export const SAMPLE_RECURRING: { category: string; title: string; amount: number; dayOfMonth: number; paymentMethod: SeedPaymentMethod }[] = [
  { category: 'Rent', title: 'Shop rent', amount: 150_000_00, dayOfMonth: 1, paymentMethod: 'BANK_TRANSFER' },
  { category: 'Salaries', title: 'Staff salaries', amount: 220_000_00, dayOfMonth: 28, paymentMethod: 'BANK_TRANSFER' },
]

/** Sample discount codes (added only while the DiscountCode table is empty). Money in paisa. */
export const SAMPLE_DISCOUNTS: { code: string; type: 'PERCENT' | 'FIXED'; value: number; minSubtotal: number; maxUses: number | null }[] = [
  { code: 'WELCOME5', type: 'PERCENT', value: 5, minSubtotal: 0, maxUses: null },
  { code: 'NIGHT10K', type: 'FIXED', value: 10_000_00, minSubtotal: 200_000_00, maxUses: 100 },
  { code: 'STUDENT7', type: 'PERCENT', value: 7, minSubtotal: 100_000_00, maxUses: 500 },
]
