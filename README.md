# Noctis — Backend API

NestJS REST API for the Noctis store: admin login with roles, team management, and (in later phases)
catalog, inventory, orders with tracking, customers, discounts, expenses and reports.

- **Stack:** NestJS 12, Prisma 6 on PostgreSQL (Neon in production), zod validation, argon2, JWT in httpOnly cookies.
- **Frontends:** [ecommerce-laptop](https://github.com/rumanmushtaq/ecommerce-laptop) (store) and
  [ecommerce-laptop-admin](https://github.com/rumanmushtaq/ecommerce-laptop-admin) (admin panel).
- **Design spec and table diagram:** see `docs/` in the ecommerce-laptop repo.

## Run locally

Requires Node 24 and Docker.

```bash
cp .env.example .env        # then set JWT_SECRET (32+ random characters) and the seed owner login
npm install
npm run db:up               # Postgres 17 on 127.0.0.1:5442 (databases noctis + noctis_test)
npm run db:migrate
npm run db:seed             # categories, the 21 store products, expense categories, sample expenses,
                            # 2 recurring expenses, 3 discount codes (only into empty tables), owner account
npm run db:import-products  # optional: the 908 products of prisma/product-sheet.json (adds only missing ones)
npm run dev                 # http://127.0.0.1:4000
```

## Tests

```bash
npm test                    # unit tests
npm run test:e2e            # API tests against the noctis_test database
```

## Deploy

- **Build command:** `npm ci && npm run build`
- **Start command:** `npm run start:prod`. It applies new database migrations, then starts the API. If you start it with
  `npm start` instead, run `npm run db:deploy` against the live database before each deploy, or requests that use a
  new column answer 500.
- **Required variables:** `DATABASE_URL`, `DIRECT_URL` (Neon's address without `-pooler`, used by migrations),
  `JWT_SECRET` (32+ characters), `NODE_ENV=production`, `WEB_ORIGIN`, `ADMIN_ORIGIN`. Leave `HOST` unset.
- **Product sheet:** `DATABASE_URL='<live url>' npm run db:import-products` once, after the migrations. Products are
  matched by SKU, so running it again never overwrites admin edits. Items without a price or photo, or that need a check
  before sale (`hold` in the JSON), arrive as drafts. "In Stock" items start at a stock of 10: set real numbers in the admin.
- **Behind a proxy other than Vercel:** `TRUST_PROXY=true`, so rate limits count each shopper.
- **Health check path:** `/` (no database) or `/health` (also checks the database).

## Shared code

`src/shared` (roles, permissions, money helpers, zod schemas) is the same folder as `src/shared` in the
admin repo. Change both together.

## Endpoints (phase 1)

| Method | Path | Who |
|---|---|---|
| GET | /health | public |
| POST | /auth/login, /auth/refresh, /auth/logout | public |
| POST | /auth/forgot-password, /auth/reset-password | public |
| GET | /auth/me | signed in |
| POST | /auth/change-password | signed in |
| GET, POST | /users | owner |
| PATCH | /users/:id | owner |
| POST | /account/register, /account/login, /account/refresh, /account/logout | public (shoppers) |
| POST | /account/forgot-password, /account/reset-password, /account/verify-email | public (shoppers) |
| GET, PATCH | /account/me | signed-in shopper |
| POST | /account/change-password, /account/resend-verification | signed-in shopper |

Full auth contract (bodies, status codes, cookies, email links): `docs/auth-contract.md`. Emails go through
Resend when `RESEND_API_KEY` is set; without it they (and their links) are written to the console log.

Every POST/PUT/PATCH/DELETE must send the header `x-noctis-csrf: 1`.

Later phases: `docs/catalog-contract.md`, `docs/store-contract.md`, `docs/orders-contract.md` and
`docs/money-content-contract.md` (expenses, recurring expenses + daily cron, discount codes, dashboard, profit & loss,
site content). `vercel.json` schedules `GET /cron/recurring-expenses` daily at 06:00 Karachi; set `CRON_SECRET` on
the project or that route answers 401.
