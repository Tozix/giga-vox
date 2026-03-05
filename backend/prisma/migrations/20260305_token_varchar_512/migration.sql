-- AlterTable: extend token column to fit JWT (255 -> 512)
ALTER TABLE "tokens" ALTER COLUMN "token" TYPE VARCHAR(512);
