-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "NodeStatus" AS ENUM ('ONLINE', 'OFFLINE', 'DRAINING');

-- CreateEnum
CREATE TYPE "TaskEventType" AS ENUM ('CREATED', 'ASSIGNED', 'REASSIGNED', 'PROGRESS', 'COMPLETED', 'FAILED', 'LEASE_EXPIRED', 'MASTER_FALLBACK');

-- CreateTable
CREATE TABLE "tokens" (
    "id" TEXT NOT NULL,
    "token" VARCHAR(255) NOT NULL,
    "name" VARCHAR(255),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transcription_tasks" (
    "id" TEXT NOT NULL,
    "task_id" VARCHAR(255) NOT NULL,
    "token_id" TEXT,
    "status" "TaskStatus" NOT NULL DEFAULT 'PENDING',
    "file_path" VARCHAR(500),
    "audio_url" VARCHAR(1000),
    "file_size" DOUBLE PRECISION,
    "duration_seconds" DOUBLE PRECISION,
    "transcript_text" TEXT,
    "text_length" INTEGER,
    "processing_time" DOUBLE PRECISION,
    "extended_result" JSONB,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "assigned_node_id" VARCHAR(255),
    "lease_expires_at" TIMESTAMP(3),
    "last_heartbeat_at" TIMESTAMP(3),
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "progress_pct" DOUBLE PRECISION,
    "last_stage" VARCHAR(100),
    "execution_source" VARCHAR(50),
    "task_params" JSONB,

    CONSTRAINT "transcription_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker_nodes" (
    "id" TEXT NOT NULL,
    "node_id" VARCHAR(255) NOT NULL,
    "status" "NodeStatus" NOT NULL DEFAULT 'OFFLINE',
    "capacity_cpu" INTEGER,
    "capacity_mem_mb" INTEGER,
    "max_queue" INTEGER NOT NULL DEFAULT 4,
    "active_jobs" INTEGER NOT NULL DEFAULT 0,
    "last_seen_at" TIMESTAMP(3),
    "version" VARCHAR(50),
    "is_master" BOOLEAN NOT NULL DEFAULT false,
    "registered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "worker_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_events" (
    "id" TEXT NOT NULL,
    "task_id" VARCHAR(255) NOT NULL,
    "event_type" "TaskEventType" NOT NULL,
    "from_node" VARCHAR(255),
    "to_node" VARCHAR(255),
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "token_statistics" (
    "id" TEXT NOT NULL,
    "token_id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requests_count" INTEGER NOT NULL DEFAULT 0,
    "audio_minutes" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "text_characters" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "token_statistics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tokens_token_key" ON "tokens"("token");

-- CreateIndex
CREATE INDEX "tokens_token_idx" ON "tokens"("token");

-- CreateIndex
CREATE UNIQUE INDEX "transcription_tasks_task_id_key" ON "transcription_tasks"("task_id");

-- CreateIndex
CREATE INDEX "transcription_tasks_task_id_idx" ON "transcription_tasks"("task_id");

-- CreateIndex
CREATE INDEX "transcription_tasks_assigned_node_id_idx" ON "transcription_tasks"("assigned_node_id");

-- CreateIndex
CREATE UNIQUE INDEX "worker_nodes_node_id_key" ON "worker_nodes"("node_id");

-- CreateIndex
CREATE INDEX "worker_nodes_node_id_idx" ON "worker_nodes"("node_id");

-- CreateIndex
CREATE INDEX "task_events_task_id_idx" ON "task_events"("task_id");

-- CreateIndex
CREATE INDEX "token_statistics_date_idx" ON "token_statistics"("date");

-- AddForeignKey
ALTER TABLE "transcription_tasks" ADD CONSTRAINT "transcription_tasks_token_id_fkey" FOREIGN KEY ("token_id") REFERENCES "tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_events" ADD CONSTRAINT "task_events_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "transcription_tasks"("task_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "token_statistics" ADD CONSTRAINT "token_statistics_token_id_fkey" FOREIGN KEY ("token_id") REFERENCES "tokens"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
