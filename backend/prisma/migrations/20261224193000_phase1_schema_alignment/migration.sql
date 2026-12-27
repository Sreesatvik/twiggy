-- AlterTable
ALTER TABLE "Cart" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "constraints" JSONB,
ADD COLUMN     "restaurantId" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "addressId" TEXT,
ADD COLUMN     "addressSnapshot" JSONB,
ADD COLUMN     "restaurantId" TEXT;

-- AlterTable
ALTER TABLE "OrderConfirmation" ADD COLUMN     "addressId" TEXT,
ADD COLUMN     "addressVersion" INTEGER,
ADD COLUMN     "effectiveConstraints" JSONB,
ADD COLUMN     "profileVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "snapshot" JSONB,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'PENDING';

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "allergenFactsSnapshot" JSONB,
ADD COLUMN     "lineTotal" INTEGER,
ADD COLUMN     "vegTypeSnapshot" "VegType";

-- AlterTable
ALTER TABLE "OrderStatusEvent" ADD COLUMN     "actorType" TEXT NOT NULL DEFAULT 'system',
ADD COLUMN     "reasonCode" TEXT,
ADD COLUMN     "userId" TEXT;

-- AlterTable
ALTER TABLE "Profile" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "Address" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT 'Home',
    "addressText" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Address_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AllergenCatalogue" (
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "AllergenCatalogue_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "ProfileAllergen" (
    "userId" TEXT NOT NULL,
    "allergenCode" TEXT NOT NULL,

    CONSTRAINT "ProfileAllergen_pkey" PRIMARY KEY ("userId","allergenCode")
);

-- CreateTable
CREATE TABLE "DishAllergenFact" (
    "dishId" TEXT NOT NULL,
    "allergenCode" TEXT NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "DishAllergenFact_pkey" PRIMARY KEY ("dishId","allergenCode")
);

-- CreateTable
CREATE TABLE "RestaurantHour" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "opensAt" TEXT NOT NULL,
    "closesAt" TEXT NOT NULL,

    CONSTRAINT "RestaurantHour_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConfirmationApproval" (
    "confirmationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "highValueAcknowledgedAt" TIMESTAMP(3),

    CONSTRAINT "ConfirmationApproval_pkey" PRIMARY KEY ("confirmationId")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "orderId" TEXT,
    "response" JSONB,
    "status" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sequenceNo" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'COMPLETE',
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolCallEvent" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "callIndex" INTEGER NOT NULL,
    "toolName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "arguments" JSONB,
    "resultSummary" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ToolCallEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Address_userId_isDefault_idx" ON "Address"("userId", "isDefault");

-- CreateIndex
CREATE UNIQUE INDEX "Address_id_userId_key" ON "Address"("id", "userId");

-- CreateIndex
CREATE INDEX "DishAllergenFact_allergenCode_status_idx" ON "DishAllergenFact"("allergenCode", "status");

-- CreateIndex
CREATE INDEX "RestaurantHour_restaurantId_weekday_idx" ON "RestaurantHour"("restaurantId", "weekday");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_userId_operation_key_key" ON "IdempotencyRecord"("userId", "operation", "key");

-- CreateIndex
CREATE INDEX "Conversation_userId_updatedAt_idx" ON "Conversation"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "Message_userId_createdAt_idx" ON "Message"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Message_conversationId_sequenceNo_key" ON "Message"("conversationId", "sequenceNo");

-- CreateIndex
CREATE INDEX "ToolCallEvent_userId_startedAt_idx" ON "ToolCallEvent"("userId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ToolCallEvent_messageId_callIndex_key" ON "ToolCallEvent"("messageId", "callIndex");

-- Backfill a normalized allergen catalogue from existing dish and profile arrays.
INSERT INTO "AllergenCatalogue" ("code", "label")
SELECT source."code", initcap(replace(source."code", '_', ' '))
FROM (
    SELECT DISTINCT lower(btrim(allergen.value)) AS "code"
    FROM "Dish" dish
    CROSS JOIN LATERAL unnest(dish."allergens") AS allergen(value)
    WHERE nullif(btrim(allergen.value), '') IS NOT NULL
    UNION
    SELECT DISTINCT lower(btrim(allergen.value)) AS "code"
    FROM "Profile" profile
    CROSS JOIN LATERAL unnest(profile."allergens") AS allergen(value)
    WHERE nullif(btrim(allergen.value), '') IS NOT NULL
) AS source
ON CONFLICT ("code") DO NOTHING;

-- Preserve each existing profile allergen in the normalized relation.
INSERT INTO "ProfileAllergen" ("userId", "allergenCode")
SELECT profile."userId", lower(btrim(allergen.value))
FROM "Profile" profile
CROSS JOIN LATERAL unnest(profile."allergens") AS allergen(value)
WHERE nullif(btrim(allergen.value), '') IS NOT NULL
ON CONFLICT ("userId", "allergenCode") DO NOTHING;

-- Existing dish arrays prove presence only; do not infer verified absence.
INSERT INTO "DishAllergenFact" ("dishId", "allergenCode", "status")
SELECT dish."id", lower(btrim(allergen.value)), 'CONTAINS'
FROM "Dish" dish
CROSS JOIN LATERAL unnest(dish."allergens") AS allergen(value)
WHERE nullif(btrim(allergen.value), '') IS NOT NULL
ON CONFLICT ("dishId", "allergenCode") DO NOTHING;

-- Copy only complete legacy addresses. Incomplete ones remain on Profile for later repair.
INSERT INTO "Address" (
    "id", "userId", "label", "addressText", "city", "latitude", "longitude",
    "version", "isDefault", "createdAt", "updatedAt"
)
SELECT
    gen_random_uuid()::text, profile."userId", 'Home', profile."address", profile."city",
    profile."latitude", profile."longitude", 1, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Profile" profile
WHERE nullif(btrim(profile."address"), '') IS NOT NULL
  AND profile."latitude" IS NOT NULL
  AND profile."longitude" IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM "Address" address WHERE address."userId" = profile."userId"
  );

-- CreateIndex
CREATE UNIQUE INDEX "Cart_id_userId_key" ON "Cart"("id", "userId");

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfileAllergen" ADD CONSTRAINT "ProfileAllergen_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Profile"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfileAllergen" ADD CONSTRAINT "ProfileAllergen_allergenCode_fkey" FOREIGN KEY ("allergenCode") REFERENCES "AllergenCatalogue"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DishAllergenFact" ADD CONSTRAINT "DishAllergenFact_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "Dish"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DishAllergenFact" ADD CONSTRAINT "DishAllergenFact_allergenCode_fkey" FOREIGN KEY ("allergenCode") REFERENCES "AllergenCatalogue"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantHour" ADD CONSTRAINT "RestaurantHour_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_addressId_userId_fkey" FOREIGN KEY ("addressId", "userId") REFERENCES "Address"("id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderConfirmation" ADD CONSTRAINT "OrderConfirmation_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "Address"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfirmationApproval" ADD CONSTRAINT "ConfirmationApproval_confirmationId_fkey" FOREIGN KEY ("confirmationId") REFERENCES "OrderConfirmation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfirmationApproval" ADD CONSTRAINT "ConfirmationApproval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolCallEvent" ADD CONSTRAINT "ToolCallEvent_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
