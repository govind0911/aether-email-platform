-- AETHER initial schema.
-- Generated from prisma/schema.prisma (Prisma 7.10.1 DMMF) because Prisma's schema engine could not be downloaded in the build sandbox.
-- Verify on a machine with network access: npm run db:check   (must report no difference)


CREATE TYPE "ConnectionStatus" AS ENUM ('ACTIVE', 'REVOKED', 'ERROR');

CREATE TYPE "SyncStatus" AS ENUM ('IDLE', 'SYNCING', 'OK', 'ERROR');

CREATE TYPE "MappedField" AS ENUM ('NAME', 'EMAIL', 'COMPANY', 'WEBSITE', 'CONTENT_TYPE', 'INDUSTRY', 'SOCIAL_URL', 'NOTES', 'CUSTOM', 'IGNORE');

CREATE TYPE "LeadStatus" AS ENUM ('PENDING', 'REVIEWED', 'APPROVED', 'CONTACTED', 'REPLIED', 'UNSUBSCRIBED', 'SUPPRESSED', 'INVALID');

CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'PREPARING', 'AWAITING_APPROVAL', 'SCHEDULED', 'RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED');

CREATE TYPE "RecipientStatus" AS ENUM ('SELECTED', 'GENERATED', 'GENERATION_FAILED', 'APPROVED', 'REJECTED', 'QUEUED', 'SENDING', 'SENT', 'FAILED', 'BOUNCED', 'REPLIED', 'UNSUBSCRIBED', 'EXCLUDED');

CREATE TYPE "EmailJobStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'BOUNCED', 'CANCELLED');

CREATE TYPE "EmailEventType" AS ENUM ('GENERATED', 'GENERATION_FAILED', 'APPROVED', 'REJECTED', 'QUEUED', 'SENDING', 'SENT', 'FAILED', 'RETRY_SCHEDULED', 'SKIPPED_SUPPRESSED', 'BOUNCED', 'REPLIED', 'UNSUBSCRIBED', 'CANCELLED');

CREATE TYPE "SuppressionReason" AS ENUM ('UNSUBSCRIBED', 'BOUNCED', 'COMPLAINT', 'MANUAL');

CREATE TABLE "User" (
  "id" UUID NOT NULL,
  "googleSub" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT,
  "image" TEXT,
  "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "GoogleConnection" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "googleAccountId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "scopes" TEXT[],
  "encryptedRefreshToken" TEXT NOT NULL,
  "keyVersion" INTEGER NOT NULL DEFAULT 1,
  "status" "ConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "SheetSource" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "connectionId" UUID NOT NULL,
  "spreadsheetId" TEXT NOT NULL,
  "spreadsheetName" TEXT NOT NULL,
  "worksheetTitle" TEXT NOT NULL,
  "worksheetId" INTEGER,
  "headerRow" INTEGER NOT NULL DEFAULT 1,
  "syncIntervalMinutes" INTEGER NOT NULL DEFAULT 5,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "syncStatus" "SyncStatus" NOT NULL DEFAULT 'IDLE',
  "lastSyncedAt" TIMESTAMP(3),
  "lastSyncError" TEXT,
  "lastSyncStats" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "SheetColumnMapping" (
  "id" UUID NOT NULL,
  "sourceId" UUID NOT NULL,
  "columnHeader" TEXT NOT NULL,
  "columnIndex" INTEGER NOT NULL,
  "field" "MappedField" NOT NULL,
  "customKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "Lead" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "sourceId" UUID,
  "email" TEXT NOT NULL,
  "name" TEXT,
  "company" TEXT,
  "website" TEXT,
  "contentType" TEXT,
  "industry" TEXT,
  "socialUrl" TEXT,
  "notes" TEXT,
  "category" TEXT,
  "customFields" JSONB NOT NULL DEFAULT '{}',
  "rowNumber" INTEGER,
  "rowHash" TEXT,
  "status" "LeadStatus" NOT NULL DEFAULT 'PENDING',
  "excluded" BOOLEAN NOT NULL DEFAULT false,
  "removedFromSourceAt" TIMESTAMP(3),
  "lastSyncedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "Template" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "tone" TEXT NOT NULL DEFAULT 'professional',
  "aiInstructions" TEXT,
  "personalizationRules" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "Campaign" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
  "sourceId" UUID,
  "gmailConnectionId" UUID,
  "categories" TEXT[],
  "categoryTemplates" JSONB NOT NULL DEFAULT '{}',
  "aiConfig" JSONB NOT NULL DEFAULT '{}',
  "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  "sendDays" INTEGER[] DEFAULT ARRAY['1','2','3','4','5']::INTEGER[],
  "windowStartMinute" INTEGER NOT NULL DEFAULT 540,
  "windowEndMinute" INTEGER NOT NULL DEFAULT 1020,
  "intervalSeconds" INTEGER NOT NULL DEFAULT 120,
  "maxPerDay" INTEGER NOT NULL DEFAULT 50,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "startAt" TIMESTAMP(3),
  "launchedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "CampaignRecipient" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "campaignId" UUID NOT NULL,
  "leadId" UUID NOT NULL,
  "templateId" UUID,
  "category" TEXT,
  "status" "RecipientStatus" NOT NULL DEFAULT 'SELECTED',
  "generatedSubject" TEXT,
  "generatedBody" TEXT,
  "personalizationSummary" TEXT,
  "warnings" JSONB NOT NULL DEFAULT '[]',
  "editedByUser" BOOLEAN NOT NULL DEFAULT false,
  "approvedAt" TIMESTAMP(3),
  "generatedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "EmailJob" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "campaignId" UUID NOT NULL,
  "recipientId" UUID NOT NULL,
  "step" INTEGER NOT NULL DEFAULT 0,
  "idempotencyKey" TEXT NOT NULL,
  "status" "EmailJobStatus" NOT NULL DEFAULT 'QUEUED',
  "toEmail" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "scheduledAt" TIMESTAMP(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3),
  "lastError" TEXT,
  "gmailMessageId" TEXT,
  "gmailThreadId" TEXT,
  "rfcMessageId" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE "EmailEvent" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "type" "EmailEventType" NOT NULL,
  "campaignId" UUID,
  "recipientId" UUID,
  "emailJobId" UUID,
  "leadId" UUID,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);

CREATE TABLE "Suppression" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "reason" "SuppressionReason" NOT NULL,
  "source" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);

CREATE TABLE "AuditLog" (
  "id" UUID NOT NULL,
  "userId" UUID,
  "action" TEXT NOT NULL,
  "entityType" TEXT,
  "entityId" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "ip" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_googleSub_key" ON "User" ("googleSub");

CREATE UNIQUE INDEX "User_email_key" ON "User" ("email");

CREATE INDEX "GoogleConnection_userId_idx" ON "GoogleConnection" ("userId");

CREATE UNIQUE INDEX "GoogleConnection_userId_googleAccountId_key" ON "GoogleConnection" ("userId", "googleAccountId");

CREATE INDEX "SheetSource_userId_idx" ON "SheetSource" ("userId");

CREATE INDEX "SheetSource_isActive_syncStatus_idx" ON "SheetSource" ("isActive", "syncStatus");

CREATE UNIQUE INDEX "SheetSource_userId_spreadsheetId_worksheetTitle_key" ON "SheetSource" ("userId", "spreadsheetId", "worksheetTitle");

CREATE UNIQUE INDEX "SheetColumnMapping_sourceId_columnHeader_key" ON "SheetColumnMapping" ("sourceId", "columnHeader");

CREATE INDEX "Lead_userId_status_idx" ON "Lead" ("userId", "status");

CREATE INDEX "Lead_userId_category_idx" ON "Lead" ("userId", "category");

CREATE INDEX "Lead_userId_email_idx" ON "Lead" ("userId", "email");

CREATE UNIQUE INDEX "Lead_sourceId_email_key" ON "Lead" ("sourceId", "email");

CREATE INDEX "Template_userId_category_idx" ON "Template" ("userId", "category");

CREATE INDEX "Campaign_userId_status_idx" ON "Campaign" ("userId", "status");

CREATE INDEX "CampaignRecipient_userId_status_idx" ON "CampaignRecipient" ("userId", "status");

CREATE INDEX "CampaignRecipient_campaignId_status_idx" ON "CampaignRecipient" ("campaignId", "status");

CREATE UNIQUE INDEX "CampaignRecipient_campaignId_leadId_key" ON "CampaignRecipient" ("campaignId", "leadId");

CREATE UNIQUE INDEX "EmailJob_idempotencyKey_key" ON "EmailJob" ("idempotencyKey");

CREATE INDEX "EmailJob_status_scheduledAt_idx" ON "EmailJob" ("status", "scheduledAt");

CREATE INDEX "EmailJob_campaignId_status_idx" ON "EmailJob" ("campaignId", "status");

CREATE INDEX "EmailJob_gmailThreadId_idx" ON "EmailJob" ("gmailThreadId");

CREATE UNIQUE INDEX "EmailJob_recipientId_step_key" ON "EmailJob" ("recipientId", "step");

CREATE INDEX "EmailEvent_userId_type_occurredAt_idx" ON "EmailEvent" ("userId", "type", "occurredAt");

CREATE INDEX "EmailEvent_campaignId_type_idx" ON "EmailEvent" ("campaignId", "type");

CREATE INDEX "EmailEvent_recipientId_idx" ON "EmailEvent" ("recipientId");

CREATE UNIQUE INDEX "Suppression_userId_email_key" ON "Suppression" ("userId", "email");

CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog" ("userId", "createdAt");

CREATE INDEX "AuditLog_action_idx" ON "AuditLog" ("action");

ALTER TABLE "GoogleConnection" ADD CONSTRAINT "GoogleConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SheetSource" ADD CONSTRAINT "SheetSource_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SheetSource" ADD CONSTRAINT "SheetSource_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "GoogleConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SheetColumnMapping" ADD CONSTRAINT "SheetColumnMapping_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "SheetSource" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Lead" ADD CONSTRAINT "Lead_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Lead" ADD CONSTRAINT "Lead_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "SheetSource" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Template" ADD CONSTRAINT "Template_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "SheetSource" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_gmailConnectionId_fkey" FOREIGN KEY ("gmailConnectionId") REFERENCES "GoogleConnection" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "Template" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailJob" ADD CONSTRAINT "EmailJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailJob" ADD CONSTRAINT "EmailJob_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailJob" ADD CONSTRAINT "EmailJob_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "CampaignRecipient" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "CampaignRecipient" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_emailJobId_fkey" FOREIGN KEY ("emailJobId") REFERENCES "EmailJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Suppression" ADD CONSTRAINT "Suppression_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
