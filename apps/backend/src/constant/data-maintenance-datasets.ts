import type { DataMaintenanceOptimizeDataset } from "@quyan/shared";

export { DATA_LIFECYCLE_DATASETS, DATA_MAINTENANCE_DATASETS, DATA_MAINTENANCE_OPTIMIZE_DATASETS } from "@quyan/shared";
export type { DataLifecycleDataset, DataMaintenanceDataset, DataMaintenanceOptimizeDataset } from "@quyan/shared";

export const DATA_MAINTENANCE_TABLES: Record<DataMaintenanceOptimizeDataset, string> = {
  api_logs: "api_logs",
  business_logs: "business_logs",
  notification_logs: "notification_logs",
  track_events: "track_events",
  heatmap_points: "heatmap_points",
  ai_request_logs: "ai_request_logs",
  relay_usages: "relay_usages",
  monthly_pass_usages: "monthly_pass_usages",
};
