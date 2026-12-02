-- DropIndex
DROP INDEX "Order_customerId_idx";

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "deliveredAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Customer_createdAt_idx" ON "Customer"("createdAt");

-- CreateIndex
CREATE INDEX "Customer_name_idx" ON "Customer"("name");

-- CreateIndex
CREATE INDEX "Customer_name_trgm_idx" ON "Customer" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Customer_phone_trgm_idx" ON "Customer" USING GIN ("phone" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Customer_email_trgm_idx" ON "Customer" USING GIN ("email" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Order_customerId_createdAt_idx" ON "Order"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_createdAt_idx" ON "Order"("createdAt");

-- CreateIndex
CREATE INDEX "Order_paymentStatus_createdAt_idx" ON "Order"("paymentStatus", "createdAt");

-- CreateIndex
CREATE INDEX "Order_total_idx" ON "Order"("total");

-- CreateIndex
CREATE INDEX "Order_discountCodeId_idx" ON "Order"("discountCodeId");

-- CreateIndex
CREATE INDEX "Order_number_trgm_idx" ON "Order" USING GIN ("number" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Order_shipName_trgm_idx" ON "Order" USING GIN ("shipName" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Order_shipPhone_trgm_idx" ON "Order" USING GIN ("shipPhone" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Order_shipEmail_trgm_idx" ON "Order" USING GIN ("shipEmail" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");

-- CreateIndex
CREATE INDEX "OrderItem_sku_trgm_idx" ON "OrderItem" USING GIN ("sku" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "ReturnItem_returnId_idx" ON "ReturnItem"("returnId");

-- CreateIndex
CREATE INDEX "ReturnItem_orderItemId_idx" ON "ReturnItem"("orderItemId");

-- CreateIndex
CREATE INDEX "ReturnRequest_orderId_idx" ON "ReturnRequest"("orderId");

-- CreateIndex
CREATE INDEX "ReturnRequest_status_createdAt_idx" ON "ReturnRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ReturnRequest_createdAt_idx" ON "ReturnRequest"("createdAt");


-- Backfill: orders delivered before this column existed take the time of their DELIVERED event.
UPDATE "Order" o SET "deliveredAt" = e."at"
FROM (SELECT "orderId", MIN("createdAt") AS "at" FROM "OrderEvent" WHERE "status" = 'DELIVERED' GROUP BY "orderId") e
WHERE e."orderId" = o."id" AND o."deliveredAt" IS NULL;

-- Order numbers: NX-10001, NX-10002, … (checkout takes nextval inside its transaction).
CREATE SEQUENCE "Order_number_seq" START WITH 10001 MINVALUE 10001 OWNED BY "Order"."number";
SELECT setval(
  '"Order_number_seq"',
  GREATEST(COALESCE((SELECT MAX(substring("number" from '^NX-(\d+)$')::bigint) FROM "Order"), 0) + 1, 10001),
  false
);
