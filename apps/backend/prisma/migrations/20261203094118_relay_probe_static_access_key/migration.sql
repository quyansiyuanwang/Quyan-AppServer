-- AlterTable
ALTER TABLE `relay_channel_probe_accounts` ADD COLUMN `credentialSource` ENUM('login', 'static') NOT NULL DEFAULT 'login';
