# Expenses, reports, discounts and site content API contract (phase 5)

Conventions as in `docs/auth-contract.md` (admin cookies, `x-noctis-csrf: 1` on writes, error body
`{ statusCode, code, message, fields? }`). Schemas and DTOs are in `src/shared/schemas/finance.ts` and
`src/shared/schemas/content.ts`. Money is paisa. Business days and months are **Asia/Karachi** (UTC+5, no DST):
"today", `salesByDay`, profit months and the recurring-expense run all use Karachi dates. Every write adds an
AuditLog row (`expense.create`, `discount.update`, `content.update`, …).

## Expense categories (`expenses.view`; writes `expenses.edit`)

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | /expense-categories | — | `{ items: ExpenseCategoryDto[] }` sorted by name | |
| POST | /expense-categories | `expenseCategorySchema` | 201 `ExpenseCategoryDto` | 409 NAME_TAKEN (`fields.name`, case-insensitive) |
| PATCH | /expense-categories/:id | `expenseCategoryUpdateSchema` | `ExpenseCategoryDto` | NAME_TAKEN, NOT_FOUND |
| DELETE | /expense-categories/:id | — | 204 | 409 IN_USE (has expenses or recurring expenses) |

Seed adds: Rent, Salaries, Utilities, Marketing, Delivery & courier, Packaging, Software, Other.

## Expenses (`expenses.view`; writes `expenses.edit`)

| Method | Path | Body / query | Success | Errors |
|---|---|---|---|---|
| GET | /expenses | `expenseListQuerySchema` | `ExpensePage` (`totalAmount` = sum of all matching rows) | |
| GET | /expenses/:id | — | `ExpenseDto` | NOT_FOUND |
| POST | /expenses | `expenseSchema` | 201 `ExpenseDto` (`createdBy` = current user) | 400 VALIDATION (`fields.categoryId` when the category doesn't exist) |
| PATCH | /expenses/:id | `expenseSchema` (full replace; `receipt: null` removes the photo, omitted keeps it) | `ExpenseDto` | |
| DELETE | /expenses/:id | — | 204 (hard delete; audit row keeps title + amount) | |
| GET | /expenses/export.csv | same query as list (no paging) | `text/csv` with header `Date,Title,Category,Amount (Rs),Payment method,Vendor,Note,Receipt` | |

Receipts upload through `/uploads/sign` / `/uploads/local` with folder **`receipts`** (allowed for
`expenses.edit`; the other folders keep `catalog.edit`/`purchasing.manage`). Dates may not be more than 1 day in the
future (400 `fields.date` "Can't be in the future").

## Recurring expenses (`expenses.view`; writes `expenses.edit`)

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | /recurring-expenses | — | `{ items: RecurringExpenseDto[] }` | |
| POST | /recurring-expenses | `recurringExpenseSchema` | 201 `RecurringExpenseDto` | |
| PATCH | /recurring-expenses/:id | `recurringExpenseUpdateSchema` | `RecurringExpenseDto` | |
| DELETE | /recurring-expenses/:id | — | 204 (expenses already created keep their data, `recurringId` → null) | |
| POST | /recurring-expenses/run | — | `RecurringRunResult` | |
| GET | /cron/recurring-expenses | header `Authorization: Bearer <CRON_SECRET>` | `RecurringRunResult` | 401 when the secret is missing/wrong or `CRON_SECRET` is unset |

Run rule (same code for the button and the cron): for each **active** row, due date this month =
`min(dayOfMonth, days in month)`. If today (Karachi) ≥ due date and `lastRunOn` is null or before the 1st of this
month → in one transaction create the Expense (date = due date, title, amount, category, payment method,
`recurringId`, `createdById` null, note "Added automatically") and set `lastRunOn` = today with a guarded
`updateMany … where lastRunOn is null or < monthStart` so two runs at once never make two expenses. A row created
after its due date this month is not back-filled for this month (set `lastRunOn` = today on create when today ≥ due
date). `nextRunOn` follows the same rule. Vercel Cron (daily, `vercel.json` `crons` → `/cron/recurring-expenses` at
`0 1 * * *` UTC = 06:00 Karachi) sends the bearer header automatically when `CRON_SECRET` is set on the project.
New env var: `CRON_SECRET` (optional; the cron route answers 401 without it).

## Discount codes (`discounts.edit` for everything)

| Method | Path | Body / query | Success | Errors |
|---|---|---|---|---|
| GET | /discounts | `discountListQuerySchema` (q matches code) | `Page<DiscountCodeDto>` + `counts: Record<DiscountState, number>` | |
| GET | /discounts/:id | — | `DiscountCodeDto` | |
| POST | /discounts | `discountCodeSchema` | 201 `DiscountCodeDto` | 409 CODE_TAKEN (`fields.code`) |
| PATCH | /discounts/:id | `discountCodeSchema` | `DiscountCodeDto` | CODE_TAKEN; 409 CODE_LOCKED (`fields.code`) when changing the code or type of a code that was used (`usedCount > 0`) |
| DELETE | /discounts/:id | — | 204 | 409 IN_USE when orders used it — deactivate instead |

`state`: `inactive` (active=false) → `used_up` (maxUses reached) → `expired` (endsAt past) → `scheduled`
(startsAt future) → `active`. The checkout already validates codes with the same rules.

## Dashboard (`dashboard.view`)

| Method | Path | Query | Success |
|---|---|---|---|
| GET | /reports/dashboard | `dashboardQuerySchema` (`days` 7/30/90) | `DashboardStats` |

- Range = the last `days` Karachi days including today. `previous*` = the `days` before that.
- Revenue/orders/AOV: orders placed in the range, status not CANCELLED, minus nothing else (refunds show in the P&L).
- `topProducts`: up to 5 by units over non-cancelled orders in the range.
- `lowStock`: active variants of non-archived products with `stock <= lowStockAt`, lowest stock first, up to 10.
- `recentOrders`: newest 6 orders of any status.
- `grossProfit` (costs.view only): Σ(unitPrice − unitCost) × qty over non-cancelled orders in the range, minus their discounts.
- `expenses` (expenses.view only): Σ expenses dated in the range.
- At most a handful of grouped SQL queries — no per-row queries.

## Profit & loss (`reports.profit`)

| Method | Path | Query | Success |
|---|---|---|---|
| GET | /reports/profit | `profitQuerySchema` | `ProfitReport` (months oldest first, zero-filled) |
| GET | /reports/profit.csv | same | `text/csv`, one row per month plus a Total row |

Month rules are in the `ProfitMonth` comments: an order counts in the month of its DELIVERED event (kept even
if it later became RETURNED); refunds count in the month the return was refunded (`resolvedAt`); cost of goods
for restocked return items is taken off in the month the return was received; expenses by their `date`.

## Site content

| Method | Path | Who | Body | Success | Errors |
|---|---|---|---|---|---|
| GET | /store/content | public | — | `SiteContentMap` (every key, stored value or default; cache headers as other /store GETs) | |
| GET | /content | content.edit | — | `{ items: SiteContentEntry[] }` in `CONTENT_KEYS` order | |
| PUT | /content/:key | content.edit | the key's schema from `CONTENT_SCHEMAS` | `SiteContentEntry` | 404 NOT_FOUND unknown key, 400 VALIDATION |
| DELETE | /content/:key | content.edit | — | `SiteContentEntry` back on the default (row removed) | |

Slider: up to 8 slides at the top of the landing page. The starter pictures are files in the storefront (`public/slides`);
the admin proxies `/slides/*` there for its preview. Hidden slides stay in the row, the website leaves them out.

Shipping: the checkout reads `shipping` via `readContent`. `freeOver = 0` means **never free** (change from the
phase 4 code, which treated 0 as always free). After a PUT the API calls the website's revalidate hook when
`WEB_REVALIDATE_URL` + `REVALIDATE_SECRET` are set (POST `{ tag: 'store' }`, header `x-revalidate-secret`); without
them the website picks changes up within its normal 60 s revalidate.
