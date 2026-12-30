# Catalog and inventory API contract (phase 2)

Same conventions as `docs/auth-contract.md`: frontends call `/api/*` on their own origin, mutating requests
send `x-noctis-csrf: 1`, errors are `{ statusCode, code, message, fields? }`. All routes below are admin-only
(admin cookies). Request bodies use the zod schemas in `src/shared/schemas/{common,catalog,inventory}.ts`;
response types are the `*Dto`, `CategoryNode`, `ProductListItem`, `ProductDetail`, `InventoryRow`,
`StockMovementDto`, `PurchaseOrderDto` and `Page<T>` interfaces there. Money is whole paisa. Dates are ISO strings.

Permissions (from `src/shared/roles.ts`): `catalog.view` (every role), `catalog.edit` (owner, manager),
`inventory.adjust` (owner, manager), `purchasing.manage` (owner, manager, accountant), `costs.view`
(owner, accountant). Fields marked "costs.view only" are left out of responses for other roles, except inside
purchase orders, where everyone with `purchasing.manage` sees unit costs and totals.

Common errors: 400 VALIDATION, 401 UNAUTHENTICATED, 403 FORBIDDEN, 404 NOT_FOUND, 409 SLUG_TAKEN
(`fields.slug`), 409 SKU_TAKEN (`fields["variants.N.sku"]`), 409 NAME_TAKEN (`fields.name`), 409 IN_USE.

Every write adds an AuditLog row (`category.create`, `product.update`, `stock.adjust`, `purchase.receive`, …).

## Uploads

| Method | Path | Who | Body | Success |
|---|---|---|---|---|
| POST | /uploads/sign | catalog.edit or purchasing.manage (`receipts`: expenses.edit, `slides`: content.edit) | `{ folder: 'categories' \| 'brands' \| 'products' \| 'receipts' \| 'slides' }` | 200 `{ mode: 'cloudinary', cloudName, apiKey, timestamp, signature, folder }` — the admin then POSTs the file to `https://api.cloudinary.com/v1_1/<cloudName>/image/upload` with those fields and stores `secure_url` + `public_id` |
| — | (same call when Cloudinary env vars are missing) | | | 200 `{ mode: 'local' }` → the admin POSTs `multipart/form-data` (`file`, `folder`) to `/uploads/local` |
| POST | /uploads/local | same | multipart: `file` (jpeg/png/webp/avif, max 5 MB), `folder` | 201 `{ url: '/api/uploads/<folder>/<name>', publicId: 'local:<folder>/<name>' }`; 404 when Cloudinary is configured or NODE_ENV=production; 400 BAD_FILE |
| GET | /uploads/:folder/:file | public | — | the stored file (local mode only) |

Cloudinary env: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` (signature = SHA-1 of the
sorted params + secret). Deleting or replacing an image does not delete it from Cloudinary in this phase.

## Categories, subcategories, attributes, brands

| Method | Path | Who | Body | Success | Errors |
|---|---|---|---|---|---|
| GET | /catalog/categories | catalog.view | — | `{ items: CategoryNode[] }` sorted by sortOrder, name (incl. inactive) | |
| POST | /catalog/categories | catalog.edit | `categorySchema` | 201 `CategoryNode` | SLUG_TAKEN |
| PATCH | /catalog/categories/:id | catalog.edit | `categoryUpdateSchema` | `CategoryNode` | SLUG_TAKEN, NOT_FOUND |
| DELETE | /catalog/categories/:id | catalog.edit | — | 204 | 409 IN_USE (has subcategories) |
| POST | /catalog/subcategories | catalog.edit | `subcategorySchema` | 201 `CategoryNode` (the parent, refreshed) | SLUG_TAKEN (within the category) |
| PATCH | /catalog/subcategories/:id | catalog.edit | `subcategoryUpdateSchema` | `CategoryNode` (parent) | |
| DELETE | /catalog/subcategories/:id | catalog.edit | — | 204 | 409 IN_USE (has products) |
| GET | /catalog/categories/:id/attributes | catalog.view | — | `{ items: AttributeDto[] }` | |
| POST | /catalog/attributes | catalog.edit | `attributeSchema` | 201 `AttributeDto` | 409 KEY_TAKEN (`fields.key`) |
| PATCH | /catalog/attributes/:id | catalog.edit | `attributeUpdateSchema` (key, type, category are fixed) | `AttributeDto` | 409 OPTION_IN_USE when removing a SELECT option a product uses (`fields.options`) |
| DELETE | /catalog/attributes/:id | catalog.edit | — | 204 (removes its product values) | |
| GET | /catalog/brands | catalog.view | — | `{ items: BrandDto[] }` | |
| POST | /catalog/brands | catalog.edit | `brandSchema` | 201 `BrandDto` | NAME_TAKEN, SLUG_TAKEN |
| PATCH | /catalog/brands/:id | catalog.edit | `brandUpdateSchema` | `BrandDto` | |
| DELETE | /catalog/brands/:id | catalog.edit | — | 204 | 409 IN_USE |

Slugs are derived from the name when omitted (`Creative Pro` → `creative-pro`, `-2` added on clashes for
derived slugs only; an explicit clashing slug is SLUG_TAKEN).

## Products

| Method | Path | Who | Body / query | Success | Errors |
|---|---|---|---|---|---|
| GET | /products | catalog.view | `productListQuerySchema` (q matches name, brand, SKU; sort `name`, `updatedAt`, `priceFrom`, `stock`) | `Page<ProductListItem>` | |
| GET | /products/:id | catalog.view | — | `ProductDetail` | NOT_FOUND |
| POST | /products | catalog.edit | `productSchema` | 201 `ProductDetail` | SLUG_TAKEN, SKU_TAKEN, 400 INVALID_ATTRIBUTE (`fields["attributes.N.value"]`: attribute not in the product's category, or value not an option / not a number) |
| PATCH | /products/:id | catalog.edit | `productSchema` (full replace of attributes, images and the variant set) | `ProductDetail` | as POST; 409 VARIANT_IN_USE when removing a variant that has stock movements or orders — deactivate it instead |
| DELETE | /products/:id | catalog.edit | — | 204, sets status ARCHIVED (never hard-deletes) | |
| POST | /products/import/check | catalog.edit | `importCheckSchema` `{ skus }` | `{ existing: string[] }` (codes already in the shop) | |
| POST | /products/import | catalog.edit | `importProductsSchema` (up to 50 products, one variant each) | `ImportResult`; existing SKUs are skipped, never changed; no price or no photo → DRAFT | 400 VALIDATION (`fields["products.N.…"]`), 409 IMPORT_CLASH |

New variants start with stock 0; stock only changes through inventory. `costPrice` in the body is ignored for
roles without `costs.view` (existing value kept). `ProductListItem.lowStock` = any active variant with
`stock <= lowStockAt`. Image `variantSku` links a photo to a variant in the same body.

## Inventory

| Method | Path | Who | Body / query | Success | Errors |
|---|---|---|---|---|---|
| GET | /inventory | catalog.view | `inventoryQuerySchema` | `Page<InventoryRow>` (one row per variant, archived products excluded) | |
| POST | /inventory/adjust | inventory.adjust | `stockAdjustmentSchema` | 201 `InventoryRow` | 409 NEGATIVE_STOCK (`fields.quantity`) |
| GET | /inventory/:variantId/movements | catalog.view | `?page&pageSize` | `Page<StockMovementDto>` newest first, with running `balance` | NOT_FOUND |

Every stock change runs in one transaction: insert StockMovement, update `Variant.stock` with a guarded
`UPDATE … WHERE stock + qty >= 0`.

## Suppliers and purchase orders

| Method | Path | Who | Body | Success | Errors |
|---|---|---|---|---|---|
| GET | /suppliers | purchasing.manage | `listQuerySchema` | `Page<SupplierDto>` | |
| POST | /suppliers | purchasing.manage | `supplierSchema` | 201 `SupplierDto` | |
| PATCH | /suppliers/:id | purchasing.manage | `supplierUpdateSchema` | `SupplierDto` | |
| DELETE | /suppliers/:id | purchasing.manage | — | 204 | 409 IN_USE (has purchase orders) |
| GET | /purchase-orders | purchasing.manage | `listQuerySchema` + `status`, `supplierId` | `Page<PurchaseOrderDto>` | |
| GET | /purchase-orders/:id | purchasing.manage | — | `PurchaseOrderDto` | |
| POST | /purchase-orders | purchasing.manage | `purchaseOrderSchema` | 201 `PurchaseOrderDto` (DRAFT, number `PO-00001`) | |
| PATCH | /purchase-orders/:id | purchasing.manage | `purchaseOrderSchema` | `PurchaseOrderDto` | 409 NOT_DRAFT |
| POST | /purchase-orders/:id/order | purchasing.manage | — | DRAFT → ORDERED, sets orderedAt | 409 BAD_STATUS |
| POST | /purchase-orders/:id/receive | purchasing.manage + inventory.adjust is NOT required | — | ORDERED → RECEIVED: PURCHASE movement per item, stock up, variant `costPrice` = weighted average `(oldStock*oldCost + qty*unitCost)/(oldStock+qty)` | 409 BAD_STATUS |
| POST | /purchase-orders/:id/cancel | purchasing.manage | — | DRAFT/ORDERED → CANCELLED | 409 BAD_STATUS |
