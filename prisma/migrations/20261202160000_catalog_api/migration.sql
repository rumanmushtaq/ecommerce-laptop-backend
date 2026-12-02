-- Brand logo public id (Cloudinary / local upload) and updatedAt
ALTER TABLE "Brand" ADD COLUMN     "logoPublicId" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "PurchaseOrderItem_purchaseId_idx" ON "PurchaseOrderItem"("purchaseId");

-- CreateIndex
CREATE INDEX "StockMovement_purchaseId_idx" ON "StockMovement"("purchaseId");

-- Purchase order numbers (PO-00001, …). Owned by the column so TRUNCATE … RESTART IDENTITY resets it.
-- Starts after any numbers already used.
CREATE SEQUENCE "PurchaseOrder_number_seq" OWNED BY "PurchaseOrder"."number";
SELECT setval(
  '"PurchaseOrder_number_seq"',
  COALESCE((SELECT MAX(substring("number" from '^PO-(\d+)$')::bigint) FROM "PurchaseOrder"), 0) + 1,
  false
);
