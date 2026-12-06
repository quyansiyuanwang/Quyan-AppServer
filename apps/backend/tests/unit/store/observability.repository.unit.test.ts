import { describe, expect, it } from "vitest";
import { DATA_LIFECYCLE_ARCHIVE_DEFAULTS } from "@/store/system/observability.repository";
import {
  DATA_LIFECYCLE_DATASETS,
  DATA_MAINTENANCE_DATASETS,
  DATA_MAINTENANCE_OPTIMIZE_DATASETS,
} from "@/constant/data-maintenance-datasets";

describe("AI request log lifecycle metadata", () => {
  it("uses a permanent archive and excludes AI audit rows from maintenance imports", () => {
    expect(DATA_LIFECYCLE_ARCHIVE_DEFAULTS.ai_request_logs).toBeNull();
    expect(DATA_MAINTENANCE_DATASETS).not.toContain("ai_request_logs");
  });

  it("allows optimization of every archived dataset except server log files", () => {
    expect(DATA_MAINTENANCE_OPTIMIZE_DATASETS).toEqual(
      DATA_LIFECYCLE_DATASETS.filter((dataset) => dataset !== "server_logs"),
    );
  });
});
