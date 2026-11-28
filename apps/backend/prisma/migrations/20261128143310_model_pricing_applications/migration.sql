-- CreateTable
CREATE TABLE `model_pricing_applications` (
    `id` VARCHAR(191) NOT NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `createTime` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updateTime` DATETIME(3) NOT NULL,
    `submittedByUserId` VARCHAR(191) NOT NULL,
    `model` VARCHAR(200) NOT NULL,
    `pendingKey` VARCHAR(340) NULL,
    `proposedPricing` JSON NOT NULL,
    `finalPricing` JSON NULL,
    `description` VARCHAR(1000) NULL,
    `reviewStatus` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `reviewedByUserId` VARCHAR(191) NULL,
    `reviewedAt` DATETIME(3) NULL,
    `reviewReason` VARCHAR(1000) NULL,
    `modelPricingId` VARCHAR(191) NULL,

    UNIQUE INDEX `model_pricing_applications_pendingKey_key`(`pendingKey`),
    INDEX `model_pricing_applications_submittedByUserId_status_createTi_idx`(`submittedByUserId`, `status`, `createTime`),
    INDEX `model_pricing_applications_reviewStatus_status_createTime_idx`(`reviewStatus`, `status`, `createTime`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
