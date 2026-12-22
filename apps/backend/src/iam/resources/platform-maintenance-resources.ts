import {
  DATA_MAINTENANCE_DATASETS,
  DATA_MAINTENANCE_OPTIMIZE_DATASETS,
  type DataMaintenanceDataset,
  type DataMaintenanceOptimizeDataset,
} from "@/constant/data-maintenance-datasets";
import { buildAcsResource, IAM_PLATFORM_ACCOUNT_ID } from "@quyan/shared";
export function isCanonicalMaintenanceRunId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,191}$/.test(value);
}
export function platformMaintenanceRunArn(id: string) {
  if (!isCanonicalMaintenanceRunId(id)) throw new Error("Invalid maintenance run identity");
  return buildAcsResource({
    service: "platform",
    region: "*",
    accountId: IAM_PLATFORM_ACCOUNT_ID,
    path: "maintenance-run/" + id,
  });
}

export function platformMaintenanceDatasetArn(dataset: string) {
  if (!isMaintenanceOptimizeDataset(dataset)) throw new Error("Invalid maintenance dataset identity");
  return buildAcsResource({
    service: "platform",
    region: "*",
    accountId: IAM_PLATFORM_ACCOUNT_ID,
    path: "maintenance-dataset/" + dataset,
  });
}

export function isMaintenanceDataset(value: unknown): value is DataMaintenanceDataset {
  return typeof value === "string" && (DATA_MAINTENANCE_DATASETS as readonly string[]).includes(value);
}

export function isMaintenanceOptimizeDataset(value: unknown): value is DataMaintenanceOptimizeDataset {
  return typeof value === "string" && (DATA_MAINTENANCE_OPTIMIZE_DATASETS as readonly string[]).includes(value);
}
