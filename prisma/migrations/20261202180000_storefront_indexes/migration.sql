-- Storefront: search uses ILIKE '%word%', so trigram indexes keep those lookups indexable.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "OrderItem_variantId_idx" ON "OrderItem"("variantId");

-- CreateIndex
CREATE INDEX "Product_name_trgm_idx" ON "Product" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "ProductAttributeValue_value_trgm_idx" ON "ProductAttributeValue" USING GIN ("value" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Variant_productId_active_price_idx" ON "Variant"("productId", "active", "price");

-- CreateIndex
CREATE INDEX "Variant_sku_trgm_idx" ON "Variant" USING GIN ("sku" gin_trgm_ops);

