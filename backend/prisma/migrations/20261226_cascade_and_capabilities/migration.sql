-- AlterTable
ALTER TABLE "worker_nodes" ADD COLUMN "capabilities" JSONB;

-- DropForeignKey
ALTER TABLE "task_events" DROP CONSTRAINT "task_events_task_id_fkey";

-- AddForeignKey
ALTER TABLE "task_events" ADD CONSTRAINT "task_events_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "transcription_tasks"("task_id") ON DELETE CASCADE ON UPDATE CASCADE;
