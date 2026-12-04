-- CreateEnum
CREATE TYPE "DiscrepancyReason" AS ENUM ('oversell', 'expired_stock_only', 'product_not_found', 'too_many_batches', 'changed_during_retry', 'apply_failed');

-- CreateEnum
CREATE TYPE "FulfillmentJobStatus" AS ENUM ('pending', 'running', 'failed');

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedWebhook" (
    "id" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedWebhook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductLock" (
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductLock_pkey" PRIMARY KEY ("shop","productId")
);

-- CreateTable
CREATE TABLE "FulfillmentPlan" (
    "shop" TEXT NOT NULL,
    "fulfillmentId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "plan" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMP(3),

    CONSTRAINT "FulfillmentPlan_pkey" PRIMARY KEY ("shop","fulfillmentId","productId")
);

-- CreateTable
CREATE TABLE "FulfillmentDiscrepancy" (
    "shop" TEXT NOT NULL,
    "fulfillmentId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "reason" "DiscrepancyReason" NOT NULL,
    "shortfall" INTEGER,
    "expiredUnits" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FulfillmentDiscrepancy_pkey" PRIMARY KEY ("shop","fulfillmentId","productId","reason")
);

-- CreateTable
CREATE TABLE "FulfillmentJob" (
    "shop" TEXT NOT NULL,
    "fulfillmentId" TEXT NOT NULL,
    "products" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "status" "FulfillmentJobStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "FulfillmentJob_pkey" PRIMARY KEY ("shop","fulfillmentId")
);

-- CreateIndex
CREATE INDEX "FulfillmentPlan_shop_productId_appliedAt_idx" ON "FulfillmentPlan"("shop", "productId", "appliedAt");

-- CreateIndex
CREATE INDEX "FulfillmentDiscrepancy_shop_createdAt_idx" ON "FulfillmentDiscrepancy"("shop", "createdAt");

-- CreateIndex
CREATE INDEX "FulfillmentJob_status_nextRunAt_idx" ON "FulfillmentJob"("status", "nextRunAt");
