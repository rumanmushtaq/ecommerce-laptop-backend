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
npm run db:seed             # categories, the 21 store products, expense categories, owner account
npm run dev                 # http://127.0.0.1:4000
```

## Tests

```bash
npm test                    # unit tests
npm run test:e2e            # API tests against the noctis_test database
```

## Shared code

`src/shared` (roles, permissions, money helpers, zod schemas) is the same folder as `src/shared` in the
admin repo. Change both together.

## Endpoints (phase 1)

| Method | Path | Who |
|---|---|---|
| GET | /health | public |
| POST | /auth/login, /auth/refresh, /auth/logout | public |
| GET | /auth/me | signed in |
| GET, POST | /users | owner |
| PATCH | /users/:id | owner |

Every POST/PUT/PATCH/DELETE must send the header `x-noctis-csrf: 1`.
