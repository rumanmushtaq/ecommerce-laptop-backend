# Storefront API contract (phase 3)

Public, read-only endpoints for the website (no login, no CSRF header needed on GETs). The website calls
`/api/*` on its own origin (rewritten to the API) from the browser, and calls the API directly
(`API_URL`) from server components. Types and the filter URL format are in `src/shared/schemas/store.ts`.
Money is paisa. Only **ACTIVE** products in **active** categories/subcategories are visible; archived or draft
products return 404. Responses are cacheable: `Cache-Control: public, max-age=30, s-maxage=60,
stale-while-revalidate=300` on every GET below.

## Filters

`GET /store/products` and `GET /store/facets` take the shop query exactly as the shop page URL has it, read with
`decodeShopFilters()` (never 400 for a malformed filter — bad values are dropped):

| Param | Meaning |
|---|---|
| `category`, `subcategory` | slugs; unknown slug → empty result (not 404) |
| `brand` | comma-separated brand slugs (OR) |
| `min`, `max` | price range in paisa, matched against the product's lowest active-variant price |
| `stock=1` | at least one active variant with stock > 0 |
| `rating` | minimum rating (product.rating >= n) |
| `q` | words; every word must match name, brand name, blurb, a variant SKU/name, or a spec value (case-insensitive) |
| `sort` | `featured` (featured first, then rating, then newest), `newest`, `price_asc`, `price_desc`, `best_selling` (units sold on non-cancelled orders, then rating), `top_rated` (rating, then reviewCount) |
| `f.<key>` | spec filter on the chosen category's attribute `key`: `v1,v2` (OR within a key, AND across keys) or `min..max` for NUMBER attributes (open ends allowed). Keys that are not filterable attributes of the category are ignored. |
| `page`, `pageSize` | `/store/products` only; pageSize 1–48, default 24 |

## Endpoints

| Method | Path | Success | Notes |
|---|---|---|---|
| GET | /store/categories | `{ items: StoreCategory[] }` | active categories → active subcategories, sorted by sortOrder; `productCount` = visible products |
| GET | /store/products | `StoreProductPage` | filters above; stable order (tie-break on slug) so pages never repeat or skip |
| GET | /store/facets | `StoreFacets` | same filters; each group's counts ignore that group's own filter (brand counts ignore `brand`, a spec's counts ignore that spec, price range ignores `min`/`max`, …). `specs` only when a category is chosen; NUMBER specs get `range` (from numberValue). Options with count 0 are kept when currently selected, otherwise left out. |
| GET | /store/products/:slug | `StoreProductDetail` | 404 NOT_FOUND unless visible. Variants: active only, sorted by sortOrder/price; `lowStock` only for 1–5; `related` = up to 8 other visible products from the same subcategory, then category, best rating first |
| GET | /store/suggest?q= | `StoreSuggestions` | q ≥ 2 chars (else empty lists); up to 6 products, 4 categories/subcategories, 4 brands; fast (single query per group, uses the same matching as `q`) |
| POST | /store/bag/quote | `{ lines: BagQuoteLine[], subtotal }` | body `bagQuoteSchema`; prices every line from the database; unknown/archived variant → status `unavailable` (quantity 0); stock 0 → `out_of_stock`; quantity above stock → `reduced` with quantity = available. Needs the `x-noctis-csrf` header like every POST. Rate limited 60/min per IP. |

## Performance

The product list must stay one or two SQL queries per request (no N+1). Add indexes the filters need
(e.g. `ProductAttributeValue(attributeId, value)`, `Variant(productId, active, price)`, a trigram or
`lower()` index for search if useful). `/store/facets` may run several grouped queries but no per-row queries.
