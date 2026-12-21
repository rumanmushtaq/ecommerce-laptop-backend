-- When a Customer row became an account. Guest orders placed before it stay hidden from the account until the
-- shopper verifies an email matching the order (a phone number alone does not prove who placed them).
ALTER TABLE "Customer" ADD COLUMN "registeredAt" TIMESTAMP(3);

-- Existing accounts keep the history they already see.
UPDATE "Customer" SET "registeredAt" = "createdAt" WHERE "passwordHash" IS NOT NULL;
