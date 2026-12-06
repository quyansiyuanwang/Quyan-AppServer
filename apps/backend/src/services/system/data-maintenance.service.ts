import { createHash } from "crypto";
import { gunzipSync } from "zlib";
import OSS from "ali-oss";
import { Prisma } from "@prisma/client";
import { env } from "@/config/env";
import type { TypedRequest } from "@/types/express";
import { getIamPrincipal } from "@/iam/request/principal-context";
import { Permission } from "@quyan/shared";
import { PermissionService } from "@/services/users/permission.service";
import { iamAccountDenied } from "@/store/users/iam-account-principal";
import { PlatformMaintenanceRunIamService } from "./platform-maintenance-run-iam.service";
import { PlatformMaintenancePreviewIamService } from "./platform-maintenance-preview-iam.service";
import { PlatformMaintenanceOptimizeIamService } from "./platform-maintenance-optimize-iam.service";
import { PlatformMaintenanceImportIamService } from "./platform-maintenance-import-iam.service";
import type { MaintenanceImportGuard } from "@/store/system/platform-maintenance-import.store";
import { optimizeBodySchema } from "@/api/schema/system/data-maintenance.schema";
import type { OptimizeRequest } from "@/api/dto/system/data-maintenance.dto";
import { BadRequestError, NotFoundError } from "@/util/errors";
import { getLogger, LogCategory } from "@/util/logger";
import { createObjectStorageClient } from "@/services/infrastructure/object-storage-client";
import {
  DATA_MAINTENANCE_DATASETS,
  DATA_MAINTENANCE_OPTIMIZE_DATASETS,
  DATA_MAINTENANCE_TABLES,
  type DataMaintenanceDataset,
  type DataMaintenanceOptimizeDataset,
} from "@/constant/data-maintenance-datasets";
import { ObservabilityRepository } from "@/store/system/observability.repository";

const logger = getLogger("DataMaintenanceService", LogCategory.SYSTEM);
const MAX_DECOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_LINE_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 2_000_000;
const IMPORT_BATCH_SIZE = 500;
const TEMPORARY_IMPORT_STORAGE_CLASS = "Standard";

const modelMeta = new Map(
  Prisma.dmmf.datamodel.models
    .filter((model) => typeof model.dbName === "string")
    .map((model) => [model.dbName as string, model]),
);

function assertDataset(value: string): asserts value is DataMaintenanceDataset {
  if (!(DATA_MAINTENANCE_DATASETS as readonly string[]).includes(value))
    throw new BadRequestError(`Unsupported maintenance dataset: ${value}`, undefined, {
      messageKey: "dataMaintenance.unsupportedDataset",
    });
}

function assertOptimizeDataset(value: string): asserts value is DataMaintenanceOptimizeDataset {
  if (!(DATA_MAINTENANCE_OPTIMIZE_DATASETS as readonly string[]).includes(value))
    throw new BadRequestError(`Unsupported maintenance dataset: ${value}`, undefined, {
      messageKey: "dataMaintenance.unsupportedDataset",
    });
}

interface ParsedArchive {
  rows: Array<Record<string, unknown> | null>;
  errors: string[];
}

function parseArchive(buffer: Buffer): ParsedArchive {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0)
    throw new BadRequestError("A gzip NDJSON file is required", undefined, {
      messageKey: "dataMaintenance.gzipNdjsonRequired",
    });
  const maxCompressedBytes = env.runtime.requestSizeLimits.archiveImportBodyLimitMb * 1024 * 1024;
  if (buffer.length > maxCompressedBytes)
    throw new BadRequestError("Archive file is too large", undefined, {
      messageKey: "dataMaintenance.archiveTooLarge",
    });
  let decompressed: Buffer;
  try {
    decompressed = gunzipSync(buffer, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  } catch {
    throw new BadRequestError("Invalid gzip archive", undefined, { messageKey: "dataMaintenance.invalidGzipArchive" });
  }
  if (decompressed.length > MAX_DECOMPRESSED_BYTES)
    throw new BadRequestError("Decompressed archive is too large", undefined, {
      messageKey: "dataMaintenance.decompressedTooLarge",
    });
  const lines = decompressed
    .toString("utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length > MAX_RECORDS)
    throw new BadRequestError("Archive contains too many records", undefined, {
      messageKey: "dataMaintenance.tooManyRecords",
    });
  const errors: string[] = [];
  const rows = lines.map((line, index) => {
    if (Buffer.byteLength(line) > MAX_LINE_BYTES)
      throw new BadRequestError(`Archive line ${index + 1} is too large`, undefined, {
        messageKey: "dataMaintenance.archiveLineTooLarge",
        messageParams: { line: index + 1 },
      });
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      if (errors.length < 20) errors.push(`line ${index + 1}: invalid JSON`);
      return null;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      if (errors.length < 20) errors.push(`line ${index + 1}: invalid record`);
      return null;
    }
    return value as Record<string, unknown>;
  });
  return { rows, errors };
}

function getOssHeaders(result: unknown): Record<string, string | undefined> {
  const headers = (result as { res?: { headers?: unknown } } | null)?.res?.headers;
  if (!headers || typeof headers !== "object") return {};
  return Object.fromEntries(
    Object.entries(headers as Record<string, unknown>).map(([key, value]) => [
      key.toLowerCase(),
      Array.isArray(value) ? String(value[0] ?? "") : String(value ?? ""),
    ]),
  );
}

function normalizeValue(value: unknown, type: string): unknown {
  if (value === null || value === undefined) return value;
  if (type === "DateTime") {
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime()))
      throw new BadRequestError("Invalid DateTime value", undefined, {
        messageKey: "dataMaintenance.invalidDateTimeValue",
      });
    return date;
  }
  if (type === "BigInt") return BigInt(String(value));
  if (type === "Int" || type === "Float") {
    const number = Number(value);
    if (!Number.isFinite(number))
      throw new BadRequestError("Invalid numeric value", undefined, {
        messageKey: "dataMaintenance.invalidNumericValue",
      });
    return number;
  }
  if (type === "Json" && typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      throw new BadRequestError("Invalid JSON value", undefined, { messageKey: "dataMaintenance.invalidJsonValue" });
    }
  }
  return value;
}

export type ImportPreviewResult = DataMaintenanceImportPreviewResponseShape;
interface DataMaintenanceImportPreviewResponseShape {
  dataset: string;
  totalCount: number;
  newCount: number;
  duplicateCount: number;
  invalidCount: number;
  missingForeignKeyCount: number;
  executable: boolean;
  errors: string[];
  rows: Array<Record<string, unknown>>;
}

export class DataMaintenanceService {
  private static instance: DataMaintenanceService;
  private ossClient: OSS | null = null;

  private constructor(
    private readonly repository = ObservabilityRepository.getInstance(),
    private readonly iamReads = PlatformMaintenanceRunIamService.getInstance(),
    private readonly permissions = PermissionService.getInstance(),
    private readonly previews = PlatformMaintenancePreviewIamService.getInstance(),
    private readonly optimizeWrites = PlatformMaintenanceOptimizeIamService.getInstance(),
    private readonly importWrites = PlatformMaintenanceImportIamService.getInstance(),
  ) {}

  public static getInstance(): DataMaintenanceService {
    if (!this.instance) this.instance = new DataMaintenanceService();
    return this.instance;
  }

  public async previewOptimizeRequest(datasets: string[], request: TypedRequest) {
    return this.previews.read("quyan:system:data_maintenance:PreviewOptimize", datasets, request, () =>
      this.optimizePreview(datasets),
    );
  }
  public async previewImportRequest(dataset: string, buffer: Buffer, request: TypedRequest) {
    return this.previews.read("quyan:system:data_maintenance:PreviewImport", [dataset], request, async () => {
      const { rows: _rows, ...response } = await this.previewImport(dataset, buffer);
      return response;
    });
  }

  public async optimizePreview(datasets: string[]) {
    const normalized = [...new Set(datasets)].map((value) => {
      assertOptimizeDataset(value);
      return value;
    });
    const items = await Promise.all(normalized.map((dataset) => this.repository.getMaintenanceTableStats(dataset)));
    return {
      items: items.map((item) => ({ ...item, executable: true })),
      totalRows: items.reduce((sum, item) => sum + item.rowCount, 0),
      totalBytes: items.reduce((sum, item) => sum + item.dataBytes + item.indexBytes, 0),
    };
  }

  public async createOptimizeRequest(input: OptimizeRequest, request: TypedRequest) {
    const parsed = optimizeBodySchema.strict().safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid maintenance optimization request", undefined, {
        messageKey: "errors.badRequest",
      });
    if (env.security.iamAuthorizationMode === "enforce") {
      const guard = await this.optimizeWrites.prepare(parsed.data.datasets, request);
      if (!guard) throw iamAccountDenied();
      const preview = await this.optimizePreview([...guard.datasets]);
      return this.optimizeWrites.create(guard, preview, this.maintenanceRequestId(request));
    }
    await this.assertLegacyRead(request);
    await this.shadowRead(() => this.optimizeWrites.prepare(parsed.data.datasets, request, false));
    return this.createOptimizeRun(parsed.data.datasets, request.user?.userId, this.maintenanceRequestId(request));
  }
  private maintenanceRequestId(request: TypedRequest) {
    const id = request.headers["x-request-id"];
    if (id !== undefined && (typeof id !== "string" || id.length > 128))
      throw new BadRequestError("Invalid maintenance request identity", undefined, { messageKey: "errors.badRequest" });
    return id;
  }

  public async createOptimizeRun(datasets: string[], actorUserId?: string, requestId?: string) {
    const preview = await this.optimizePreview(datasets);
    return this.repository.createMaintenanceRun({
      operation: "optimize",
      dataset: null,
      tableNames: preview.items.map((item) => item.tableName),
      startedByUserId: actorUserId,
      requestId,
      totalCount: preview.totalRows,
      result: preview.items,
    });
  }

  public async previewImport(dataset: string, buffer: Buffer): Promise<ImportPreviewResult> {
    assertDataset(dataset);
    const parsed = parseArchive(buffer);
    const rows = parsed.rows;
    const meta = modelMeta.get(DATA_MAINTENANCE_TABLES[dataset]);
    if (!meta)
      throw new BadRequestError("Unsupported archive dataset", undefined, {
        messageKey: "dataMaintenance.unsupportedArchiveDataset",
      });

    const allowedFields = new Map(
      meta.fields.filter((field) => field.kind === "scalar").map((field) => [field.name, field]),
    );
    const errors: string[] = [...parsed.errors];
    const normalizedRows: Array<Record<string, unknown>> = [];
    let invalidCount = 0;
    for (const [index, row] of rows.entries()) {
      try {
        if (!row) throw new Error("invalid record");
        if (typeof row.id !== "string" || row.id.length === 0) throw new Error("id is required");
        const unknown = Object.keys(row).filter((key) => !allowedFields.has(key));
        if (unknown.length > 0) throw new Error(`unknown fields: ${unknown.join(", ")}`);
        const normalized: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row))
          normalized[key] = normalizeValue(value, allowedFields.get(key)!.type);
        normalizedRows.push(normalized);
      } catch (error) {
        invalidCount += 1;
        if (errors.length < 20)
          errors.push(`line ${index + 1}: ${String(error instanceof Error ? error.message : error)}`);
      }
    }

    const delegate = (this.repository as any).getDatasetDelegate(dataset);
    const ids = normalizedRows.map((row) => String(row.id));
    const existingIds = await this.findExistingIds(delegate, ids);
    const seenIds = new Set<string>();
    const duplicateCount = ids.reduce((count, id) => {
      if (existingIds.has(id) || seenIds.has(id)) return count + 1;
      seenIds.add(id);
      return count;
    }, 0);
    const missingForeignKeyCount = await this.countMissingForeignKeys(dataset, normalizedRows);
    return {
      dataset,
      totalCount: rows.length,
      newCount: Math.max(0, normalizedRows.length - duplicateCount),
      duplicateCount,
      invalidCount,
      missingForeignKeyCount,
      executable: invalidCount === 0 && missingForeignKeyCount === 0,
      errors,
      rows: normalizedRows,
    };
  }

  public async createImportRequest(dataset: string, buffer: Buffer, request: TypedRequest) {
    if (request.headers["x-maintenance-confirmation"] !== "IMPORT")
      throw new BadRequestError("Confirmation phrase is invalid", undefined, {
        messageKey: "system.invalidConfirmationPhrase",
      });
    assertDataset(dataset);
    const requestId = this.maintenanceRequestId(request);
    if (env.security.iamAuthorizationMode === "enforce") {
      const guard = await this.importWrites.prepare([dataset], request);
      if (!guard) throw iamAccountDenied();
      return this.createImportRun(dataset, buffer, guard.users.principal.subjectUserId, requestId, guard);
    }
    await this.assertLegacyRead(request);
    await this.shadowRead(() => this.importWrites.prepare([dataset], request, false));
    return this.createImportRun(dataset, buffer, request.user?.userId, requestId);
  }
  public async createImportRun(
    dataset: string,
    buffer: Buffer,
    actorUserId?: string,
    requestId?: string,
    guard?: MaintenanceImportGuard,
  ) {
    if (
      guard &&
      (guard.datasets.length !== 1 ||
        guard.datasets[0] !== dataset ||
        guard.users.principal.subjectUserId !== actorUserId)
    )
      throw iamAccountDenied();
    assertDataset(dataset);
    const preview = await this.previewImport(dataset, buffer);
    if (!preview.executable)
      throw new BadRequestError(
        `Archive preview failed: ${preview.errors.join("; ") || "missing foreign key"}`,
        undefined,
        { messageKey: "dataMaintenance.archivePreviewFailed" },
      );
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const objectKey = `${env.integrations.objectStorage.staging.prefix}/maintenance/import/${new Date().toISOString().slice(0, 10)}/${Date.now()}-${sha256}.ndjson.gz`;
    const client = this.getOssClient();
    try {
      await client.put(objectKey, buffer, {
        headers: {
          "Content-Type": "application/gzip",
          "x-oss-meta-sha256": sha256,
          "x-oss-storage-class": TEMPORARY_IMPORT_STORAGE_CLASS,
        },
      });
      const metadata = getOssHeaders(await client.head(objectKey));
      if (
        metadata["x-oss-meta-sha256"] !== sha256 ||
        Number(metadata["content-length"] || 0) !== buffer.length ||
        metadata["x-oss-storage-class"]?.toLowerCase() !== TEMPORARY_IMPORT_STORAGE_CLASS.toLowerCase()
      ) {
        throw new BadRequestError("Uploaded archive verification failed", undefined, {
          messageKey: "dataMaintenance.archiveVerificationFailed",
        });
      }
      if (guard)
        return await this.importWrites.create(
          guard,
          {
            objectKey,
            totalCount: preview.totalCount,
            invalidCount: preview.invalidCount,
            duplicateCount: preview.duplicateCount,
          },
          requestId,
        );
      return await this.repository.createMaintenanceRun({
        operation: "import",
        dataset,
        tableNames: [DATA_MAINTENANCE_TABLES[dataset]],
        startedByUserId: actorUserId,
        requestId,
        tempObjectKey: objectKey,
        totalCount: preview.totalCount,
        invalidCount: preview.invalidCount,
        result: { duplicateCount: preview.duplicateCount },
      });
    } catch (error) {
      try {
        await this.getOssClient().delete(objectKey);
      } catch {
        logger.warn("Failed to cleanup temporary archive after task creation failure", {
          reason: "maintenance-staging-cleanup-unavailable",
        });
      }
      throw error;
    }
  }

  public async listRuns(
    page: number,
    pageSize: number,
    filters?: { operation?: string; runStatus?: string },
    request?: TypedRequest,
  ) {
    const query = { ...filters, page, pageSize };
    if (env.security.iamAuthorizationMode === "enforce") return this.iamReads.list(query, request);
    await this.assertLegacyRead(request);
    if (request) await this.shadowRead(() => this.iamReads.diagnose(query, request));
    return this.repository.listMaintenanceRuns(page, pageSize, filters);
  }

  public async getRun(id: string, request?: TypedRequest) {
    if (env.security.iamAuthorizationMode === "enforce") {
      const run = await this.iamReads.get(id, request);
      if (!run) throw iamAccountDenied();
      return run;
    }
    await this.assertLegacyRead(request);
    if (request) await this.shadowRead(() => this.iamReads.get(id, request, false));
    const run = await this.repository.getMaintenanceRun(id);
    if (!run)
      throw new NotFoundError("Maintenance run not found", undefined, { messageKey: "dataMaintenance.runNotFound" });
    return run;
  }

  private async assertLegacyRead(request?: TypedRequest) {
    if (!request) return;
    const principal = getIamPrincipal(request);
    if (
      !principal ||
      !(
        await this.permissions.checkUserPermissions(
          principal.subjectUserId,
          [Permission.SYSTEM_DATA_MAINTENANCE_MANAGE],
          {
            assumedRoleSessionId: principal.roleSessionId,
          },
        )
      ).hasPermission
    )
      throw iamAccountDenied();
  }
  private async shadowRead(read: () => Promise<unknown>) {
    if (env.security.iamAuthorizationMode !== "shadow") return;
    try {
      await read();
    } catch {
      getLogger("DataMaintenanceIamBridge", LogCategory.SECURITY).warn("Maintenance IAM shadow evaluation failed", {
        reason: "iam-evaluation-denied-or-unavailable",
      });
    }
  }

  public async processQueuedRuns(limit = 3): Promise<void> {
    const runs = await this.repository.listQueuedMaintenanceRuns(limit);
    for (const run of runs) await this.processRun(run.id);
  }

  public async processRun(id: string): Promise<void> {
    const run = await this.repository.getMaintenanceRun(id);
    if (!run || run.runStatus !== "queued") return;
    await this.repository.updateMaintenanceRun(id, { runStatus: "running", startedAt: new Date() });
    try {
      if (run.operation === "optimize") {
        const tables = Array.isArray(run.tableNames) ? run.tableNames.map(String) : [];
        let completed = 0;
        for (const table of tables) {
          const dataset = DATA_MAINTENANCE_OPTIMIZE_DATASETS.find((key) => DATA_MAINTENANCE_TABLES[key] === table);
          if (!dataset)
            throw new BadRequestError("Invalid optimize table", undefined, {
              messageKey: "dataMaintenance.invalidOptimizeTable",
            });
          await this.repository.optimizeTable(dataset);
          completed += 1;
          await this.repository.updateMaintenanceRun(id, {
            result: { completedTables: completed, totalTables: tables.length },
          });
        }
        await this.repository.updateMaintenanceRun(id, {
          runStatus: "completed",
          completedAt: new Date(),
          result: { completedTables: completed },
        });
      } else if (run.operation === "import" && run.dataset && run.tempObjectKey) {
        const result = await this.importFromOss(id, run.dataset, run.tempObjectKey);
        await this.repository.updateMaintenanceRun(id, {
          runStatus: "completed",
          completedAt: new Date(),
          insertedCount: result.insertedCount,
          skippedCount: result.skippedCount,
          failedCount: result.failedCount,
          result,
        });
      } else {
        throw new BadRequestError("Invalid maintenance task", undefined, {
          messageKey: "dataMaintenance.invalidMaintenanceTask",
        });
      }
    } catch (error) {
      await this.repository.updateMaintenanceRun(id, {
        runStatus: "failed",
        completedAt: new Date(),
        errorMessage: String(error instanceof Error ? error.message : error),
      });
      logger.error("Data maintenance task failed", { id, error: String(error) });
    } finally {
      if (run.tempObjectKey) {
        try {
          await this.getOssClient().delete(run.tempObjectKey);
        } catch (error) {
          logger.warn("Failed to delete maintenance temporary object", {
            key: run.tempObjectKey,
            error: String(error),
          });
        }
      }
    }
  }

  private async importFromOss(runId: string, dataset: string, objectKey: string) {
    assertDataset(dataset);
    const result = await this.getOssClient().get(objectKey);
    const buffer = Buffer.isBuffer(result.content) ? result.content : Buffer.from(result.content as Uint8Array);
    const preview = await this.previewImport(dataset, buffer);
    if (!preview.executable)
      throw new BadRequestError("Archive is no longer valid", undefined, {
        messageKey: "dataMaintenance.archiveNoLongerValid",
      });
    const delegate = (this.repository as any).getDatasetDelegate(dataset);
    if (!delegate)
      throw new BadRequestError("Unsupported archive dataset", undefined, {
        messageKey: "dataMaintenance.unsupportedArchiveDataset",
      });
    let insertedCount = 0;
    for (let offset = 0; offset < preview.rows.length; offset += IMPORT_BATCH_SIZE) {
      const batch = preview.rows.slice(offset, offset + IMPORT_BATCH_SIZE);
      const created = await delegate.createMany({ data: batch, skipDuplicates: true });
      insertedCount += created.count;
      await this.repository.updateMaintenanceRun(runId, {
        insertedCount,
        skippedCount: offset + batch.length - insertedCount,
      });
    }
    return {
      totalCount: preview.totalCount,
      insertedCount,
      skippedCount: preview.totalCount - insertedCount,
      failedCount: 0,
    };
  }

  private async countMissingForeignKeys(dataset: string, rows: Array<Record<string, unknown>>): Promise<number> {
    const repository = this.repository as any;
    if (dataset === "relay_usages") {
      const ids = [
        ...new Set(rows.map((row) => row.relayTokenId).filter((value): value is string => typeof value === "string")),
      ];
      const set = await this.findExistingIds(repository.getDelegateByName("relayToken"), ids);
      const logicalIds = [
        ...new Set(
          rows.map((row) => row.logicalRequestId).filter((value): value is string => typeof value === "string"),
        ),
      ];
      const logicalSet = await this.findExistingIds(repository.getDelegateByName("relayLogicalRequest"), logicalIds);
      return rows.filter(
        (row) =>
          typeof row.relayTokenId !== "string" ||
          !set.has(row.relayTokenId) ||
          (row.logicalRequestId !== null &&
            row.logicalRequestId !== undefined &&
            (typeof row.logicalRequestId !== "string" || !logicalSet.has(row.logicalRequestId))),
      ).length;
    }
    if (dataset === "monthly_pass_usages") {
      const ids = [
        ...new Set(
          rows.map((row) => row.userMonthlyPassId).filter((value): value is string => typeof value === "string"),
        ),
      ];
      const set = await this.findExistingIds(repository.getDelegateByName("userMonthlyPass"), ids);
      return rows.filter((row) => typeof row.userMonthlyPassId !== "string" || !set.has(row.userMonthlyPassId)).length;
    }
    return 0;
  }

  private async findExistingIds(delegate: any, ids: string[]): Promise<Set<string>> {
    const result = new Set<string>();
    if (!delegate || ids.length === 0) return result;
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const rows = await delegate.findMany({
        where: { id: { in: ids.slice(offset, offset + 1000) } },
        select: { id: true },
      });
      for (const row of rows as Array<{ id: string }>) result.add(row.id);
    }
    return result;
  }

  private getOssClient(): OSS {
    if (this.ossClient) return this.ossClient;
    this.ossClient = createObjectStorageClient(env.integrations.objectStorage.staging, "staging");
    return this.ossClient;
  }
}
