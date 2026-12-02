# Orders, checkout, tracking, returns and customers API contract (phase 4)

Conventions as in `docs/auth-contract.md`. Schemas, DTOs, status rules (`ORDER_TRANSITIONS`, `canMoveOrder`),
provinces and couriers are in `src/shared/schemas/orders.ts`. Money is paisa. Order numbers are `NX-10001`,
`NX-10002`, … (Postgres sequence starting at 10001).

## Checkout (public, shopper cookie optional)

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| POST | /checkout/quote | `{ lines, promoCode? }` (subset of `checkoutSchema`) | `CheckoutQuote` | 400 INVALID_PROMO (`fields.promoCode`, message says why: unknown, expired, not started, used up, inactive, below minimum) |
| POST | /checkout | `checkoutSchema` | 201 `CheckoutResult` | 409 OUT_OF_STOCK (`fields["lines.N.quantity"]`, body also has `quote`), 409 PRICE_CHANGED (server total ≠ `expectedTotal`; body has `quote: CheckoutQuote`), 400 INVALID_PROMO, 429 |

Rules:
- Prices, discount and shipping come from the database only. Shipping from SiteContent `shipping`
  `{ flatFee, freeOver }` (paisa; default Rs 500 flat, free over Rs 100,000) — applied to the subtotal after
  discount.
- Promo: `DiscountCode` active, within `startsAt`/`endsAt`, `usedCount < maxUses`, subtotal ≥ `minSubtotal`.
  PERCENT = floor(subtotal × value / 100); FIXED = min(value, subtotal). Usage is counted in the same transaction
  (guarded update, so the last use can't be taken twice).
- One transaction: lock variants (stable id order to avoid deadlocks), `StockService.move(SALE, -qty, orderId)`
  for every line, create the order + items (name, variant name, SKU, first image, unit price and unit cost
  snapshot), first `OrderEvent` PENDING ("Order placed"), promo usage.
- Customer: signed-in shopper (valid `nc_at`) → their customer row. Otherwise find by phone or create one
  (name from the form). Only set the guest row's email if it is empty and no other customer has that email;
  the order always keeps `shipEmail`.
- Confirmation email to `shipEmail` (or the account email) with items, total, and the tracking link
  `${WEB_ORIGIN}/track?number=NX-…&phone=…`. Never blocks the response.
- Rate limit: 10 checkouts per minute per IP (own throttle bucket, raisable in tests like the others).

## Tracking and returns (public)

| Method | Path | Body / query | Success | Errors |
|---|---|---|---|---|
| GET | /track | `trackQuerySchema` (`?number=&phone=`) | `TrackingView` (no-store) | 404 NOT_FOUND when number and phone don't match (same answer for both cases), 429 (20/min/IP) |
| POST | /returns | `returnRequestSchema` | 201 `{ id, status }` | 404 as above; 409 NOT_RETURNABLE (not DELIVERED, or more than `RETURN_WINDOW_DAYS` days since the DELIVERED event, or quantity above what is left to return — `fields["items.N.quantity"]`), 409 RETURN_OPEN (an open request already covers that item) |

`TrackingView.items[].returnableQuantity` = bought − already returned or in an open request.
`canRequestReturn` = delivered, inside the window, and something left to return.

## Shopper account (cookie `nc_at`)

| Method | Path | Success |
|---|---|---|
| GET | /account/orders | `{ items: ShopperOrder[] }` newest first |
| GET | /account/orders/:number | `TrackingView` (own orders only, else 404) |

## Admin orders (`orders.view`; writes `orders.edit`)

| Method | Path | Body / query | Success | Errors |
|---|---|---|---|---|
| GET | /orders | `orderListQuerySchema` (q: number, customer name, phone, email, SKU; sort `createdAt`, `total`, `number`) | `Page<OrderListItem>` + `counts: Record<OrderStatus, number>` for status tabs | |
| GET | /orders/:id | — | `OrderDetail` (`profit` and item `unitCost` for costs.view only) | NOT_FOUND |
| POST | /orders/:id/status | `orderStatusUpdateSchema` | `OrderDetail` | 409 BAD_TRANSITION (not in `ORDER_TRANSITIONS`, guarded update so two admins can't both move it) |
| POST | /orders/:id/notes | `orderNoteSchema` | `OrderDetail` (adds an event with the current status) | |
| POST | /orders/:id/payment | `{ status: 'PAID' }` | `OrderDetail` | 409 BAD_PAYMENT (only UNPAID → PAID, and only once the order is SHIPPED, OUT_FOR_DELIVERY or DELIVERED) |

Status side effects: CANCELLED → `StockService.move(CANCEL_RESTOCK, +qty)` per item and give back promo usage;
SHIPPED stores courier + tracking number; emails to the shopper on CONFIRMED, SHIPPED (with courier and tracking
number), OUT_FOR_DELIVERY, DELIVERED and CANCELLED. Every change writes an OrderEvent (with `userId`) and an
AuditLog row.

## Admin returns (`orders.view`; writes `orders.edit`)

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | /returns | `returnListQuerySchema` | `Page<ReturnDto>` + `counts` per status | |
| GET | /returns/:id | — | `ReturnDto` | |
| POST | /returns/:id/approve | `returnDecisionSchema` | `ReturnDto` (REQUESTED → APPROVED) | 409 BAD_STATUS |
| POST | /returns/:id/reject | `returnDecisionSchema` | REQUESTED/APPROVED → REJECTED, resolvedAt | 409 BAD_STATUS |
| POST | /returns/:id/receive | `returnReceiveSchema` | APPROVED → RECEIVED; `StockService.move(RETURN, +qty)` for items marked restock | 409 BAD_STATUS |
| POST | /returns/:id/refund | `returnRefundSchema` | RECEIVED → REFUNDED, refundAmount, resolvedAt; when everything bought is now returned+refunded the order becomes RETURNED and paymentStatus REFUNDED; partial refunds leave the order DELIVERED | 409 BAD_STATUS, 400 REFUND_TOO_HIGH (more than paid minus earlier refunds) |

Each step adds a customer-visible OrderEvent note ("Return approved", …) on the order and emails the shopper.

## Admin customers (`customers.view`)

| Method | Path | Query | Success |
|---|---|---|---|
| GET | /customers | `customerListQuerySchema` (q: name, phone, email; sort `totalSpent`, `orderCount`, `lastOrderAt`, `name`, `createdAt`) | `Page<CustomerListItem>` |
| GET | /customers/:id | — | `CustomerDetail` (addresses = distinct shipping addresses from orders, newest first) |

`totalSpent` = sum of order totals that are not CANCELLED, minus refunded amounts.
