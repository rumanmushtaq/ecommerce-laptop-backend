import { z } from 'zod'

/**
 * Public storefront contract: the shop page's filters live in the URL, and the same
 * encode/decode functions are used by the website (to build links) and the API (to read them).
 *
 *   /shop?category=laptops&subcategory=gaming&brand=asus,apple&min=10000000&max=50000000
 *        &stock=1&rating=4&q=oled&sort=price_asc&f.memory=16GB,32GB&f.screen_size=14..16
 */

export const SHOP_SORTS = ['featured', 'newest', 'price_asc', 'price_desc', 'best_selling', 'top_rated'] as const
export type ShopSort = (typeof SHOP_SORTS)[number]

export const SHOP_SORT_LABELS: Record<ShopSort, string> = {
  featured: 'Featured',
  newest: 'Newest',
  price_asc: 'Price: low to high',
  price_desc: 'Price: high to low',
  best_selling: 'Best selling',
  top_rated: 'Top rated',
}

/** A spec filter: a set of exact values (SELECT/TEXT/BOOLEAN) or a numeric range (NUMBER). */
export type SpecFilter = { values: string[] } | { min?: number; max?: number }

export interface ShopFilters {
  category?: string
  subcategory?: string
  brands: string[]
  /** paisa */
  minPrice?: number
  /** paisa */
  maxPrice?: number
  inStock: boolean
  /** minimum rating, 1–5 */
  rating?: number
  q?: string
  sort: ShopSort
  /** keyed by attribute key */
  specs: Record<string, SpecFilter>
  page: number
}

export const EMPTY_SHOP_FILTERS: ShopFilters = { brands: [], inStock: false, sort: 'featured', specs: {}, page: 1 }

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const KEY = /^[a-z][a-z0-9_]{0,39}$/
const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
const int = (v: string | undefined, min: number, max: number) => {
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined
}
const num = (v: string) => {
  if (v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

type QueryLike = URLSearchParams | Record<string, string | string[] | undefined>

function toRecord(query: QueryLike): Record<string, string | undefined> {
  if (query instanceof URLSearchParams) return Object.fromEntries(query.entries())
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(query)) out[k] = Array.isArray(v) ? v[0] : v
  return out
}

/**
 * Reads shop filters from a URL query. Never throws: unknown or malformed values are dropped,
 * so a hand-edited URL still shows a sensible page.
 */
export function decodeShopFilters(query: QueryLike): ShopFilters {
  const r = toRecord(query)
  const specs: Record<string, SpecFilter> = {}
  for (const [k, v] of Object.entries(r)) {
    if (!k.startsWith('f.') || v === undefined) continue
    const key = k.slice(2)
    if (!KEY.test(key) || Object.keys(specs).length >= 20) continue
    if (v.includes('..')) {
      const [lo, hi] = v.split('..')
      const min = num(lo ?? '')
      const max = num(hi ?? '')
      if (min !== undefined || max !== undefined) specs[key] = { min, max }
    } else {
      const values = list(v)
        .filter((x) => x.length <= 60)
        .slice(0, 30)
      if (values.length) specs[key] = { values }
    }
  }
  const category = r.category && SLUG.test(r.category) ? r.category : undefined
  const sort = SHOP_SORTS.includes(r.sort as ShopSort) ? (r.sort as ShopSort) : 'featured'
  const q = r.q?.trim().slice(0, 100) || undefined
  let minPrice = int(r.min, 0, 10_000_000_000)
  let maxPrice = int(r.max, 0, 10_000_000_000)
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) [minPrice, maxPrice] = [maxPrice, minPrice]
  return {
    category,
    subcategory: category && r.subcategory && SLUG.test(r.subcategory) ? r.subcategory : undefined,
    brands: list(r.brand)
      .filter((b) => SLUG.test(b))
      .slice(0, 30),
    minPrice,
    maxPrice,
    inStock: r.stock === '1' || r.stock === 'true',
    rating: int(r.rating, 1, 5),
    q,
    sort,
    specs,
    page: int(r.page, 1, 1000) ?? 1,
  }
}

/** Writes shop filters as a stable, minimal query (defaults left out, keys sorted). */
export function encodeShopFilters(f: Partial<ShopFilters>, opts: { includePage?: boolean } = {}): URLSearchParams {
  const p = new URLSearchParams()
  if (f.category) p.set('category', f.category)
  if (f.category && f.subcategory) p.set('subcategory', f.subcategory)
  if (f.brands?.length) p.set('brand', [...f.brands].sort().join(','))
  if (f.minPrice !== undefined) p.set('min', String(f.minPrice))
  if (f.maxPrice !== undefined) p.set('max', String(f.maxPrice))
  if (f.inStock) p.set('stock', '1')
  if (f.rating) p.set('rating', String(f.rating))
  if (f.q) p.set('q', f.q)
  if (f.sort && f.sort !== 'featured') p.set('sort', f.sort)
  for (const key of Object.keys(f.specs ?? {}).sort()) {
    const s = f.specs![key]
    if ('values' in s) {
      if (s.values.length) p.set(`f.${key}`, [...s.values].sort().join(','))
    } else if (s.min !== undefined || s.max !== undefined) p.set(`f.${key}`, `${s.min ?? ''}..${s.max ?? ''}`)
  }
  if (opts.includePage && f.page && f.page > 1) p.set('page', String(f.page))
  return p
}

export const storePageSizeSchema = z.coerce.number().int().min(1).max(48).default(24)

// ---------- Response shapes ----------

export interface StoreCategory {
  slug: string
  name: string
  description: string | null
  image: string | null
  productCount: number
  subcategories: { slug: string; name: string; image: string | null; productCount: number }[]
}

export interface StoreProductCard {
  slug: string
  name: string
  brand: { slug: string; name: string }
  category: { slug: string; name: string }
  subcategory: { slug: string; name: string }
  blurb: string
  badge: string | null
  image: string | null
  /** second photo for hover, if any */
  hoverImage: string | null
  /** lowest active variant price, paisa */
  price: number
  /** compare-at of that variant, paisa */
  compareAtPrice: number | null
  rating: number
  reviewCount: number
  inStock: boolean
  /** set when total stock across active variants is 1–5 */
  lowStock: number | null
  /** id of the cheapest in-stock variant (or cheapest overall) for one-click "Add to bag" */
  defaultVariantId: string
  variantCount: number
  /** up to 4 headline specs, e.g. ["Ryzen 9", "RTX 5080", "32GB"] */
  highlights: string[]
}

export interface StoreProductPage {
  items: StoreProductCard[]
  total: number
  page: number
  pageSize: number
}

export interface FacetOption {
  value: string
  label: string
  count: number
}

/** Counts for the filter sidebar. Each group's counts ignore that group's own filter (multi-select friendly). */
export interface StoreFacets {
  categories: { slug: string; name: string; count: number; subcategories: { slug: string; name: string; count: number }[] }[]
  brands: (FacetOption & { slug: string })[]
  /** paisa, over the products matching every filter except price */
  price: { min: number; max: number } | null
  inStock: number
  ratings: { rating: number; count: number }[]
  /** filterable attributes of the selected category (empty when no category is chosen) */
  specs: {
    key: string
    name: string
    type: 'TEXT' | 'NUMBER' | 'SELECT' | 'BOOLEAN'
    unit: string | null
    options: FacetOption[]
    /** NUMBER only */
    range: { min: number; max: number } | null
  }[]
  total: number
}

export interface StoreVariant {
  id: string
  sku: string
  name: string
  options: { color?: string; memory?: string; storage?: string }
  price: number
  compareAtPrice: number | null
  /** exact count only when 1–5, otherwise null with inStock telling the story */
  lowStock: number | null
  inStock: boolean
  image: string | null
}

export interface StoreProductDetail {
  slug: string
  name: string
  brand: { slug: string; name: string; logo: string | null }
  category: { slug: string; name: string }
  subcategory: { slug: string; name: string }
  blurb: string
  description: string | null
  badge: string | null
  rating: number
  reviewCount: number
  images: { url: string; alt: string | null; variantId: string | null }[]
  specs: { key: string; name: string; value: string; unit: string | null }[]
  variants: StoreVariant[]
  /** landing-page 3D model link (seeded products only) */
  model3d: string | null
  variant3d: string | null
  related: StoreProductCard[]
}

export interface StoreSuggestions {
  products: { slug: string; name: string; brand: string; image: string | null; price: number }[]
  categories: { slug: string; name: string; subcategory: string | null; subcategoryName: string | null }[]
  brands: { slug: string; name: string }[]
}

/** Bag line priced by the server (POST /store/bag/quote). */
export interface BagQuoteLine {
  variantId: string
  slug: string
  productName: string
  variantName: string
  sku: string
  image: string | null
  price: number
  compareAtPrice: number | null
  quantity: number
  /** max the shopper may buy now (stock, capped at 9) */
  available: number
  status: 'ok' | 'reduced' | 'out_of_stock' | 'unavailable'
}

export const bagQuoteSchema = z.object({
  lines: z
    .array(z.object({ variantId: z.string().min(1).max(40), quantity: z.number().int().min(1).max(9) }))
    .max(50),
})
export type BagQuoteInput = z.infer<typeof bagQuoteSchema>
