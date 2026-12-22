export const DATA_MAINTENANCE_OPTIMIZE_DATASETS = [
  'api_logs',
  'business_logs',
  'notification_logs',
  'track_events',
  'heatmap_points',
  'ai_request_logs',
  'relay_usages',
  'monthly_pass_usages',
] as const

export type DataMaintenanceOptimizeDataset = (typeof DATA_MAINTENANCE_OPTIMIZE_DATASETS)[number]

export const DATA_LIFECYCLE_DATASETS = [
  ...DATA_MAINTENANCE_OPTIMIZE_DATASETS,
  'server_logs',
] as const
export type DataLifecycleDataset = (typeof DATA_LIFECYCLE_DATASETS)[number]

// Archive import requires an explicit opt-in independent of table optimization.
export const DATA_MAINTENANCE_DATASETS = [
  'api_logs',
  'business_logs',
  'notification_logs',
  'track_events',
  'heatmap_points',
  'relay_usages',
  'monthly_pass_usages',
] as const satisfies readonly DataMaintenanceOptimizeDataset[]

export type DataMaintenanceDataset = (typeof DATA_MAINTENANCE_DATASETS)[number]
