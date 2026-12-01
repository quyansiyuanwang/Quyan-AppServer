-- AlterTable
ALTER TABLE `oauth_access_tokens` ADD COLUMN `deviceSessionId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `oauth_refresh_tokens` ADD COLUMN `deviceSessionId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `oauth_device_authorizations` (
    `id` VARCHAR(191) NOT NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `createTime` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updateTime` DATETIME(3) NOT NULL,
    `oauthClientId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `deviceCodeHash` VARCHAR(191) NOT NULL,
    `userCodeHash` VARCHAR(191) NOT NULL,
    `deviceName` VARCHAR(100) NOT NULL,
    `scopes` JSON NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `intervalSeconds` INTEGER NOT NULL DEFAULT 5,
    `nextPollAt` DATETIME(3) NOT NULL,
    `decision` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `decidedAt` DATETIME(3) NULL,
    `consumedAt` DATETIME(3) NULL,

    UNIQUE INDEX `oauth_device_authorizations_deviceCodeHash_key`(`deviceCodeHash`),
    UNIQUE INDEX `oauth_device_authorizations_userCodeHash_key`(`userCodeHash`),
    INDEX `oauth_device_authorizations_status_expiresAt_idx`(`status`, `expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `oauth_device_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `status` INTEGER NOT NULL DEFAULT 1,
    `createTime` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updateTime` DATETIME(3) NOT NULL,
    `oauthClientId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `deviceName` VARCHAR(100) NOT NULL,
    `scopes` JSON NOT NULL,
    `grantedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastUsedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `idleExpiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,

    INDEX `oauth_device_sessions_userId_status_createTime_idx`(`userId`, `status`, `createTime`),
    INDEX `oauth_device_sessions_status_idleExpiresAt_idx`(`status`, `idleExpiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `oauth_access_tokens` ADD CONSTRAINT `oauth_access_tokens_deviceSessionId_fkey` FOREIGN KEY (`deviceSessionId`) REFERENCES `oauth_device_sessions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `oauth_refresh_tokens` ADD CONSTRAINT `oauth_refresh_tokens_deviceSessionId_fkey` FOREIGN KEY (`deviceSessionId`) REFERENCES `oauth_device_sessions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `oauth_device_authorizations` ADD CONSTRAINT `oauth_device_authorizations_oauthClientId_fkey` FOREIGN KEY (`oauthClientId`) REFERENCES `oauth_clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `oauth_device_authorizations` ADD CONSTRAINT `oauth_device_authorizations_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `oauth_device_sessions` ADD CONSTRAINT `oauth_device_sessions_oauthClientId_fkey` FOREIGN KEY (`oauthClientId`) REFERENCES `oauth_clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `oauth_device_sessions` ADD CONSTRAINT `oauth_device_sessions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
