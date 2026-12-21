# Auth API contract

Every frontend reaches the API through its own origin: `/api/*` is rewritten to the API, so cookies are
first-party. All POST/PUT/PATCH/DELETE requests send `x-noctis-csrf: 1`. Errors are
`{ statusCode, code, message, fields? }` (`fields` keyed by dotted path). Schemas and types come from
`src/shared` (same folder in the backend, admin and website repos).

## Admin users (cookies `nx_at` 15 min, `nx_rt` 30 days)

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| POST | /auth/login | `loginSchema` | 200 `SessionUser` + cookies | 401 INVALID_CREDENTIALS, 429 RATE_LIMITED |
| POST | /auth/refresh | — | 200 `SessionUser`, rotated cookies | 401 UNAUTHENTICATED |
| POST | /auth/logout | — | 204 | — |
| GET | /auth/me | — | 200 `SessionUser` | 401 UNAUTHENTICATED |
| POST | /auth/forgot-password | `forgotPasswordSchema` | 204 always (no account enumeration) | 429 |
| POST | /auth/reset-password | `resetPasswordSchema` | 204; all of the user's sessions revoked | 400 INVALID_TOKEN (unknown, used or expired) |
| POST | /auth/change-password | `changePasswordSchema` (signed in) | 204; other sessions revoked, current cookies rotated | 400 WRONG_PASSWORD (fields.currentPassword) |

Reset email link: `${ADMIN_ORIGIN}/reset-password?token=<token>`, valid 30 minutes, single use.

## Shoppers (cookies `nc_at` 15 min, `nc_rt` 30 days)

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| POST | /account/register | `customerRegisterSchema` | 201 `SessionCustomer` + cookies; verification email sent | 409 EMAIL_TAKEN (fields.email), 409 PHONE_TAKEN (fields.phone), 429 |
| POST | /account/login | `loginSchema` | 200 `SessionCustomer` + cookies | 401 INVALID_CREDENTIALS, 429 |
| POST | /account/refresh | — | 200 `SessionCustomer`, rotated cookies | 401 UNAUTHENTICATED |
| POST | /account/logout | — | 204 | — |
| GET | /account/me | — | 200 `SessionCustomer` | 401 UNAUTHENTICATED |
| PATCH | /account/me | `customerProfileSchema` | 200 `SessionCustomer` | 409 PHONE_TAKEN |
| POST | /account/change-password | `changePasswordSchema` | 204 (as admin) | 400 WRONG_PASSWORD |
| POST | /account/forgot-password | `forgotPasswordSchema` | 204 always | 429 |
| POST | /account/reset-password | `resetPasswordSchema` | 204; sessions revoked | 400 INVALID_TOKEN |
| POST | /account/verify-email | `verifyEmailSchema` | 200 `SessionCustomer` (works signed out too) | 400 INVALID_TOKEN |
| POST | /account/resend-verification | — (signed in) | 204 | 429 |

Links: `${WEB_ORIGIN}/account/reset-password?token=…` (30 minutes) and
`${WEB_ORIGIN}/account/verify-email?token=…` (48 hours).

A guest who checked out before (a `Customer` row with that phone and no password) can register with the same
phone: the account claims that row. A phone number alone proves nothing, so `/account/orders` shows the orders
placed before sign-up (`Customer.registeredAt`) only once the shopper has verified an email that matches the
order's email. Orders placed after sign-up show at once. The guest can always track any order by number + phone.

## Email

`MailService.send({ to, subject, html, text })`. With `RESEND_API_KEY` set it sends through Resend's HTTP API
from `MAIL_FROM` (default `Noctis <onboarding@resend.dev>`); without it, it logs the message and the link to
the console. In tests the last messages are kept in memory for assertions.
