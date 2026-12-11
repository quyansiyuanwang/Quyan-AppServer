-- AlterTable
ALTER TABLE `ai_request_logs` ADD COLUMN `capacityDiagnostics` JSON NULL;

-- CreateIndex
CREATE INDEX `relay_logical_requests_createTime_idx` ON `relay_logical_requests`(`createTime`);

-- CreateIndex
CREATE INDEX `relay_logical_requests_requestId_idx` ON `relay_logical_requests`(`requestId`);
