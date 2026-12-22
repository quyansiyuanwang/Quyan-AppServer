import { createHash } from "crypto";
import { createReadStream, createWriteStream, promises as fs } from "fs";
import { tmpdir } from "os";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { createGzip, gzipSync } from "zlib";
import { expiredServerLogFiles, openServerLogFile, serverLogDirectory } from "@/util/server-log-files";
import type { Request } from "express";
import OSS from "ali-oss";
import { env } from "@/config/env";
import { CONFIG_KEYS } from "@/constant/config-keys";
import { getLogger, LogCategory } from "@/util/logger";
import { createObjectStorageClient } from "@/services/infrastructure/object-storage-client";
import { ApiError, BadRequestError, NotFoundError, InternalServerError } from "@/util/errors";
import { ObservabilityRepository } from "@/store/system/observability.repository";
import { DATA_LIFECYCLE_DATASETS, type DataLifecycleDataset } from "@/constant/data-maintenance-datasets";
import { ConfigService } from "@/services/system/config.service";
import { PlatformLifecycleReadIamService } from "./platform-lifecycle-read-iam.service";
import { PlatformLifecycleHistoryIamService } from "./platform-lifecycle-history-iam.service";
import { PlatformLifecycleExecutionIamService } from "./platform-lifecycle-execution-iam.service";
import type { LifecycleExecutionGuard } from "@/store/system/platform-lifecycle-execution.store";
import { PlatformLifecycleControlIamService } from "./platform-lifecycle-control-iam.service";
import BusinessLogService from "./businesslog.service";
import { OperationType, OperationCategory } from "@/constant/operation-type";
import { extractClientIp } from "@/util/ip-extractor";
import {
  updateLifecyclePolicyBodySchema,
  updateLifecycleScheduleBodySchema,
} from "@/api/schema/system/data-lifecycle.schema";
import {
  PlatformLifecycleDownloadIamService,
  type LifecycleDownloadGuard,
} from "./platform-lifecycle-download-iam.service";
import { PermissionService } from "@/services/users/permission.service";
import { Permission } from "@quyan/shared";
import { getIamPrincipal } from "@/iam/request/principal-context";
import { isLifecycleDataset } from "@/iam/resources/platform-lifecycle-resources";
import { lifecycleCandidatesQuerySchema } from "@/api/schema/system/data-lifecycle.schema";
import type { TypedRequest } from "@/types/express";
import { iamAccountDenied } from "@/store/users/iam-account-principal";

const logger = getLogger("DataLifecycleService", LogCategory.SYSTEM);
const ARCHIVE_BATCH_SIZE = 100;
const ARCHIVE_UPLOAD_BYTES_PER_SECOND = 192 * 1024;
const SERVER_LOG_DATASET = "server_logs" as const;
const DEFAULT_SCHEDULE_TIME = "03:20";
const SCHEDULE_TIMEZONE = "Asia/Shanghai";

const isDataset = (value: string): value is DataLifecycleDataset =>
  (DATA_LIFECYCLE_DATASETS as readonly string[]).includes(value);

function stringifyArchiveRow(row: Record<string, unknown>): string {
  return JSON.stringify(row, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
}

async function createVerifiedArchiveObject(
  client: OSS,
  objectKey: string,
  source: Buffer | AsyncIterable<Uint8Array>,
  compress: boolean,
): Promise<{ sha256: string; byteSize: number }> {
  if (typeof client.putStream !== "function") {
    const chunks: Buffer[] = [];
    if (Buffer.isBuffer(source)) chunks.push(source);
    else for await (const chunk of source) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const compressed = compress ? gzipSync(body, { level: 6 }) : body;
    const sha256 = createHash("sha256").update(compressed).digest("hex");
    await (client as OSS & { put: OSS["put"] }).put(objectKey, compressed, {
      headers: {
        "Content-Type": "application/gzip",
        "x-oss-meta-sha256": sha256,
      },
    });
    const head = await client.head(objectKey);
    const metadata = Object.fromEntries(
      Object.entries((head.res.headers || {}) as Record<string, string | undefined>).map(([key, value]) => [
        key.toLowerCase(),
        value,
      ]),
    );
    if (metadata["x-oss-meta-sha256"] !== sha256 || Number(metadata["content-length"] || 0) !== compressed.byteLength)
      throw new Error("Archive object verification failed");
    return { sha256, byteSize: compressed.byteLength };
  }

  const workDirectory = await fs.mkdtemp(`${tmpdir()}/appserver-archive-`);
  const archivePath = `${workDirectory}/archive.gz`;
  try {
    const input = Buffer.isBuffer(source) ? Readable.from([source]) : Readable.from(source);
    if (compress) await pipeline(input, createGzip({ level: 6 }), createWriteStream(archivePath, { flags: "wx" }));
    else await pipeline(input, createWriteStream(archivePath, { flags: "wx" }));

    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    const { size: byteSize } = await fs.stat(archivePath);
    const startedAt = Date.now();
    let streamedBytes = 0;
    const throttled = createReadStream(archivePath).pipe(
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          streamedBytes += chunk.length;
          const elapsedBudget = (streamedBytes / ARCHIVE_UPLOAD_BYTES_PER_SECOND) * 1000;
          const delay = Math.ceil(startedAt + elapsedBudget - Date.now());
          if (delay > 0) setTimeout(() => callback(null, chunk), delay);
          else callback(null, chunk);
        },
      }),
    );
    await client.putStream(objectKey, throttled, {
      contentLength: byteSize,
      headers: {
        "Content-Type": "application/gzip",
        "x-oss-meta-sha256": sha256,
      },
    } as OSS.PutStreamOptions);
    const head = await client.head(objectKey);
    const metadata = Object.fromEntries(
      Object.entries((head.res.headers || {}) as Record<string, string | undefined>).map(([key, value]) => [
        key.toLowerCase(),
        value,
      ]),
    );
    if (metadata["x-oss-meta-sha256"] !== sha256 || Number(metadata["content-length"] || 0) !== byteSize)
      throw new Error("Archive object verification failed");
    return { sha256, byteSize };
  } finally {
    await fs.rm(workDirectory, { recursive: true, force: true });
  }
}

function candidateSummaryValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  return String(value)
    .replace(/Bearer\s+[^\s,]+/gi, "Bearer ***")
    .replace(
      /((?:authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|password|secret|token))=([^&\s]+)/gi,
      "$1=***",
    )
    .replace(/\b[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "***TOKEN***")
    .replace(/\s+/g, " ")
    .slice(0, 180);
}

export class DataLifecycleService {
  private static instance: DataLifecycleService;
  private ossClient: OSS | null = null;

  private constructor(
    private readonly repository: ObservabilityRepository = ObservabilityRepository.getInstance(),
    private readonly configService: ConfigService = ConfigService.getInstance(),
    private readonly iamReads = PlatformLifecycleReadIamService.getInstance(),
    private readonly iamHistory = PlatformLifecycleHistoryIamService.getInstance(),
    private readonly iamDownloads = PlatformLifecycleDownloadIamService.getInstance(),
    private readonly iamControls = PlatformLifecycleControlIamService.getInstance(),
    private readonly businessLogs = BusinessLogService.getInstance(),
    private readonly permissions = PermissionService.getInstance(),
    private readonly iamExecution = PlatformLifecycleExecutionIamService.getInstance(),
  ) {}

  public static getInstance(): DataLifecycleService {
    if (!this.instance) this.instance = new DataLifecycleService();
    return this.instance;
  }

  public async initialize(): Promise<void> {
    await this.repository.ensureLifecyclePolicies();
  }

  public async listPoliciesRequest(request: TypedRequest) {
    return this.iamReads.readDatasets(
      "quyan:system:data_lifecycle:ListPolicies",
      DATA_LIFECYCLE_DATASETS,
      request,
      async (allowed) => {
        if (env.security.iamAuthorizationMode !== "enforce") return this.listPolicies();
        if (!allowed.size) return [];
        const policies = (await this.repository.listLifecyclePolicies()).filter(
          (p) => p.status === 1 && isLifecycleDataset(p.dataset) && allowed.has(p.dataset),
        );
        const result = await Promise.all(
          policies.map(async (policy) => ({
            ...policy,
            candidateCount: await this.countCandidates(
              policy.dataset as DataLifecycleDataset,
              this.cutoff(policy.hotRetentionDays),
            ),
          })),
        );
        const current = await this.repository.listLifecyclePolicies();
        if (
          policies.some(
            (p) =>
              !current.some(
                (c) =>
                  c.id === p.id &&
                  c.dataset === p.dataset &&
                  c.status === 1 &&
                  c.updateTime.getTime() === p.updateTime.getTime(),
              ),
          )
        )
          throw iamAccountDenied();
        return result;
      },
    );
  }
  public async getScheduleRequest(request: TypedRequest) {
    return this.iamReads.readSchedule(request, () => this.getSchedule());
  }
  public async previewRequest(dataset: string, request: TypedRequest) {
    return this.iamReads.readDatasets("quyan:system:data_lifecycle:PreviewPolicy", [dataset], request, () =>
      this.readActivePolicy(dataset, () => this.preview(dataset)),
    );
  }
  public async listCandidatesRequest(dataset: string, page: number, pageSize: number, request: TypedRequest) {
    const parsed = lifecycleCandidatesQuerySchema.strict().safeParse({ page, pageSize });
    if (!parsed.success)
      throw new BadRequestError("Invalid lifecycle candidate query", undefined, { messageKey: "errors.badRequest" });
    return this.iamReads.readDatasets("quyan:system:data_lifecycle:ListCandidates", [dataset], request, () =>
      this.readActivePolicy(dataset, () => this.listCandidates(dataset, page, pageSize)),
    );
  }

  private async readActivePolicy<T>(dataset: string, read: () => Promise<T>): Promise<T> {
    if (env.security.iamAuthorizationMode !== "enforce") return read();
    if (!isLifecycleDataset(dataset)) throw iamAccountDenied();
    const policy = await this.repository.getLifecyclePolicy(dataset);
    if (!policy || policy.status !== 1) throw iamAccountDenied();
    const result = await read();
    const current = await this.repository.getLifecyclePolicy(dataset);
    if (
      !current ||
      current.id !== policy.id ||
      current.status !== 1 ||
      current.updateTime.getTime() !== policy.updateTime.getTime()
    )
      throw iamAccountDenied();
    return result;
  }

  public async listPolicies() {
    const policies = await this.repository.listLifecyclePolicies();
    return Promise.all(
      policies.map(async (policy) => ({
        ...policy,
        candidateCount: isDataset(policy.dataset)
          ? await this.countCandidates(policy.dataset, this.cutoff(policy.hotRetentionDays))
          : 0,
      })),
    );
  }

  public async getSchedule() {
    const configs = await this.configService.getMultiple([
      CONFIG_KEYS.DATA_LIFECYCLE.SCHEDULE_ENABLED,
      CONFIG_KEYS.DATA_LIFECYCLE.SCHEDULE_TIME,
    ]);
    return {
      enabled: configs[CONFIG_KEYS.DATA_LIFECYCLE.SCHEDULE_ENABLED] !== "false",
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(configs[CONFIG_KEYS.DATA_LIFECYCLE.SCHEDULE_TIME] || "")
        ? configs[CONFIG_KEYS.DATA_LIFECYCLE.SCHEDULE_TIME]
        : DEFAULT_SCHEDULE_TIME,
      timezone: SCHEDULE_TIMEZONE,
    };
  }

  private async auditLifecycleControl(
    request: TypedRequest,
    resourceType: string,
    resourceId: string,
    changes: Record<string, string | number | boolean>,
  ) {
    await this.businessLogs.logOperation({
      operationType: OperationType.SYSTEM_CONFIG_UPDATE,
      operationCategory: OperationCategory.SYSTEM,
      actorUserId: getIamPrincipal(request)?.subjectUserId,
      targetResourceType: resourceType,
      targetResourceId: resourceId,
      description: "Authorized lifecycle configuration updated",
      changes,
      success: true,
      ipAddress: extractClientIp(request),
    });
  }
  public async updatePolicyRequest(
    dataset: string,
    input: { enabled: boolean; hotRetentionDays: number },
    request: TypedRequest,
  ) {
    const parsed = updateLifecyclePolicyBodySchema.strict().safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid lifecycle policy update", undefined, { messageKey: "errors.badRequest" });
    if (env.security.iamAuthorizationMode !== "enforce") {
      await this.legacyLifecycleRead(request);
      await this.shadowLifecycleRead(() =>
        this.iamControls.prepare("quyan:system:data_lifecycle:UpdatePolicy", request, dataset, false),
      );
      return this.updatePolicy(dataset, parsed.data.enabled, parsed.data.hotRetentionDays);
    }
    const guard = await this.iamControls.prepare("quyan:system:data_lifecycle:UpdatePolicy", request, dataset);
    if (!guard) throw iamAccountDenied();
    const policy = await this.iamControls.updatePolicy(guard, parsed.data);
    await this.auditLifecycleControl(request, "LIFECYCLE_POLICY", policy.id, { dataset, ...parsed.data });
    const candidateCount = await this.countCandidates(
      policy.dataset as DataLifecycleDataset,
      this.cutoff(policy.hotRetentionDays),
    );
    await guard.users.recheck();
    const current = await this.iamControls.policyTarget(guard);
    if (
      !current ||
      current.id !== policy.id ||
      current.status !== 1 ||
      current.updateTime.getTime() !== policy.updateTime.getTime()
    )
      throw iamAccountDenied();
    return { ...policy, candidateCount };
  }
  public async updateScheduleRequest(input: { enabled: boolean; time: string }, request: TypedRequest) {
    const parsed = updateLifecycleScheduleBodySchema.strict().safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid lifecycle schedule update", undefined, { messageKey: "errors.badRequest" });
    if (env.security.iamAuthorizationMode !== "enforce") {
      await this.legacyLifecycleRead(request);
      await this.shadowLifecycleRead(() =>
        this.iamControls.prepare("quyan:system:data_lifecycle:UpdateSchedule", request, undefined, false),
      );
      return this.updateSchedule(parsed.data, getIamPrincipal(request)?.subjectUserId, request);
    }
    const guard = await this.iamControls.prepare("quyan:system:data_lifecycle:UpdateSchedule", request);
    if (!guard) throw iamAccountDenied();
    await this.iamControls.updateSchedule(guard, parsed.data);
    await this.auditLifecycleControl(request, "LIFECYCLE_SCHEDULE", "default", parsed.data);
    await guard.users.recheck();
    return { ...parsed.data, timezone: SCHEDULE_TIMEZONE };
  }

  public async updateSchedule(input: { enabled: boolean; time: string }, actorUserId?: string, request?: Request) {
    await this.configService.setMultiple(
      {
        [CONFIG_KEYS.DATA_LIFECYCLE.SCHEDULE_ENABLED]: String(input.enabled),
        [CONFIG_KEYS.DATA_LIFECYCLE.SCHEDULE_TIME]: input.time,
      },
      actorUserId,
      request,
    );
    return this.getSchedule();
  }

  public async updatePolicy(dataset: string, enabled: boolean, hotRetentionDays: number) {
    if (!isDataset(dataset))
      throw new BadRequestError("Unsupported lifecycle dataset", undefined, {
        messageKey: "dataLifecycle.unsupportedDataset",
      });
    if (!Number.isInteger(hotRetentionDays) || hotRetentionDays < 1 || hotRetentionDays > 3650)
      throw new BadRequestError("hotRetentionDays must be between 1 and 3650", undefined, {
        messageKey: "dataLifecycle.hotRetentionDaysRange",
      });
    const policy = await this.repository.updateLifecyclePolicy(dataset, { enabled, hotRetentionDays });
    return {
      ...policy,
      candidateCount: await this.countCandidates(dataset, this.cutoff(hotRetentionDays)),
    };
  }

  public async preview(dataset: string) {
    if (!isDataset(dataset))
      throw new BadRequestError("Unsupported lifecycle dataset", undefined, {
        messageKey: "dataLifecycle.unsupportedDataset",
      });
    const policy = await this.repository.getLifecyclePolicy(dataset);
    if (!policy)
      throw new NotFoundError("Lifecycle policy not found", undefined, { messageKey: "dataLifecycle.policyNotFound" });
    const cutoffAt = this.cutoff(policy.hotRetentionDays);
    const candidateCount = await this.countCandidates(dataset, cutoffAt);
    return {
      dataset,
      cutoffAt,
      candidateCount,
      enabled: policy.enabled,
    };
  }

  public async listCandidates(dataset: string, page: number, pageSize: number) {
    if (!isDataset(dataset))
      throw new BadRequestError("Unsupported lifecycle dataset", undefined, {
        messageKey: "dataLifecycle.unsupportedDataset",
      });
    const policy = await this.repository.getLifecyclePolicy(dataset);
    if (!policy)
      throw new NotFoundError("Lifecycle policy not found", undefined, { messageKey: "dataLifecycle.policyNotFound" });
    const cutoffAt = this.cutoff(policy.hotRetentionDays);
    const candidateCount = await this.countCandidates(dataset, cutoffAt);
    const skip = (page - 1) * pageSize;
    const items =
      dataset === SERVER_LOG_DATASET
        ? (await this.listServerLogCandidates(cutoffAt))
            .slice(skip, skip + pageSize)
            .map((candidate) => ({ id: candidate.name, createTime: candidate.date, summary: candidate.name }))
        : (await this.repository.listDatasetCandidates(dataset, cutoffAt, skip, pageSize)).map((record) => ({
            id: String(record.id),
            createTime: record.createTime as Date,
            summary: this.candidateSummary(dataset, record),
          }));
    return { dataset, cutoffAt, candidateCount, items };
  }

  private async failExecution(guard: LifecycleExecutionGuard, runId: string, error: unknown): Promise<never> {
    try {
      await this.iamExecution.repository.fail(guard, runId);
    } catch {
      logger.warn("Lifecycle execution failure state could not be saved", { reason: "run-bookkeeping-unavailable" });
    }
    if (error instanceof ApiError) throw error;
    throw new InternalServerError("Lifecycle archive interrupted", undefined, {
      messageKey: "errors.internalServerError",
    });
  }

  public async runPolicyRequest(dataset: string, request: TypedRequest) {
    if (env.security.iamAuthorizationMode !== "enforce") {
      await this.legacyLifecycleRead(request);
      await this.shadowLifecycleRead(() =>
        this.iamExecution.prepare("quyan:system:data_lifecycle:RunPolicy", [dataset], request),
      );
      return this.runPolicy(dataset, "manual", request.user?.userId);
    }
    const [guard] = await this.iamExecution.prepare("quyan:system:data_lifecycle:RunPolicy", [dataset], request);
    if (!guard) throw iamAccountDenied();
    return this.runPolicy(dataset, "manual", guard.users.principal.subjectUserId, guard);
  }

  public async runPoliciesRequest(datasets: string[], request: TypedRequest) {
    if (env.security.iamAuthorizationMode !== "enforce") {
      await this.legacyLifecycleRead(request);
      await this.shadowLifecycleRead(() =>
        this.iamExecution.prepare("quyan:system:data_lifecycle:RunBatch", datasets, request),
      );
      return this.runPolicies(datasets, "manual", request.user?.userId);
    }
    const guards = await this.iamExecution.prepare("quyan:system:data_lifecycle:RunBatch", datasets, request);
    return this.runPolicies(datasets, "manual", getIamPrincipal(request)?.subjectUserId, guards);
  }

  public async runPolicy(
    dataset: string,
    runType: "manual" | "scheduled",
    startedByUserId?: string,
    guard?: LifecycleExecutionGuard,
  ) {
    if (!isDataset(dataset))
      throw new BadRequestError("Unsupported lifecycle dataset", undefined, {
        messageKey: "dataLifecycle.unsupportedDataset",
      });
    if (!env.integrations.objectStorage.archive.enabled)
      throw new BadRequestError("Archive OSS is not configured", undefined, {
        messageKey: "dataLifecycle.archiveOssNotConfigured",
      });
    if (
      guard &&
      (guard.dataset !== dataset || runType !== "manual" || startedByUserId !== guard.users.principal.subjectUserId)
    )
      throw iamAccountDenied();
    await guard?.recheck();
    const policy = guard?.policy ?? (await this.repository.getLifecyclePolicy(dataset));
    if (!policy)
      throw new NotFoundError("Lifecycle policy not found", undefined, { messageKey: "dataLifecycle.policyNotFound" });
    if (!policy.enabled && runType === "scheduled") return null;

    const cutoffAt = this.cutoff(policy.hotRetentionDays);
    const candidateCount = await this.countCandidates(dataset, cutoffAt);
    await guard?.recheck();
    const run = guard
      ? await this.iamExecution.repository.start(guard, cutoffAt, candidateCount)
      : await this.repository.createLifecycleRun({
          policyId: policy.id,
          dataset,
          runType,
          cutoffAt,
          startedByUserId,
        });
    if (candidateCount === 0) {
      if (guard) {
        try {
          await this.iamExecution.repository.complete(guard, run.id);
          await guard.recheck();
        } catch (error) {
          return this.failExecution(guard, run.id, error);
        }
      } else await this.repository.updateLifecycleRun(run.id, { runStatus: "completed", completedAt: new Date() });
      return { runId: run.id, candidateCount: 0, archivedCount: 0, deletedCount: 0 };
    }

    if (dataset === SERVER_LOG_DATASET) return this.archiveServerLogs({ policy, run, candidateCount, cutoffAt, guard });

    try {
      let archivedCount = 0;
      let deletedCount = 0;
      let batchNumber = 0;
      let lastArtifact: Awaited<ReturnType<ObservabilityRepository["createArchiveArtifact"]>> | undefined;
      const client = this.getOssClient();

      // Fetch the oldest remaining rows after each successful deletion. The small batch
      // bounds database and process memory while preserving complete-run behavior.
      while (true) {
        await guard?.recheck();
        const records = await this.repository.listDatasetBatch(dataset, cutoffAt, ARCHIVE_BATCH_SIZE);
        if (records.length === 0) break;

        await guard?.recheck();
        const objectKey = this.objectKey(dataset, run.id, cutoffAt, batchNumber);
        const rows = async function* () {
          for (const record of records) yield Buffer.from(`${stringifyArchiveRow(record)}\n`, "utf8");
        };
        await guard?.recheck();
        const { sha256, byteSize } = await createVerifiedArchiveObject(client, objectKey, rows(), true);
        await guard?.recheck();

        const ids = records.map((record) => String(record.id)).filter(Boolean);
        if (ids.length === 0) throw new Error("Archive batch contained no identifiable records");
        const artifactInput = {
          lifecycleRunId: run.id,
          dataset,
          objectKey,
          sha256,
          recordCount: ids.length,
          byteSize: BigInt(byteSize),
          expiresAt:
            policy.archiveRetentionDays == null
              ? null
              : new Date(Date.now() + policy.archiveRetentionDays * 24 * 60 * 60 * 1000),
        };
        await guard?.recheck();
        const committed = guard
          ? await this.iamExecution.repository.commitArchive(guard, artifactInput, records)
          : undefined;
        lastArtifact = committed?.artifact ?? (await this.repository.createArchiveArtifact(artifactInput));
        const batchDeletedCount = committed?.deletedCount ?? (await this.repository.deleteDatasetIds(dataset, ids));
        archivedCount += ids.length;
        deletedCount += batchDeletedCount;
        batchNumber += 1;
        if (!guard) await this.repository.updateLifecycleRun(run.id, { candidateCount, archivedCount, deletedCount });
      }

      if (guard) {
        await guard.recheck();
        await this.iamExecution.repository.complete(guard, run.id);
        await guard.recheck();
      } else {
        await this.repository.updateLifecycleRun(run.id, {
          candidateCount,
          archivedCount,
          deletedCount,
          runStatus: "completed",
          completedAt: new Date(),
        });
        await this.repository.updateLifecyclePolicy(dataset, {
          enabled: policy.enabled,
          hotRetentionDays: policy.hotRetentionDays,
          lastRunAt: new Date(),
        });
      }
      return { runId: run.id, artifact: lastArtifact, candidateCount, archivedCount, deletedCount };
    } catch (error) {
      if (guard) return this.failExecution(guard, run.id, error);
      const message = error instanceof Error ? error.message : String(error);
      await this.repository.updateLifecycleRun(run.id, {
        candidateCount,
        runStatus: "failed",
        errorMessage: message,
        completedAt: new Date(),
      });
      throw error;
    }
  }

  public async runPolicies(
    datasets: string[] | undefined,
    runType: "manual" | "scheduled",
    startedByUserId?: string,
    guards?: LifecycleExecutionGuard[],
  ) {
    if (
      guards &&
      (runType !== "manual" ||
        guards.some(
          (g) =>
            g.action !== "quyan:system:data_lifecycle:RunBatch" || g.users.principal.subjectUserId !== startedByUserId,
        ))
    )
      throw iamAccountDenied();
    const recheck = async () => {
      for (const guard of guards ?? []) await guard.recheck();
    };
    await recheck();
    const policies = guards?.map((g) => g.policy) ?? (await this.repository.listLifecyclePolicies());
    const selected = guards
      ? policies
      : datasets?.length
        ? policies.filter((policy) => datasets.includes(policy.dataset))
        : policies.filter((policy) => policy.enabled);
    const selectedDatasets = new Set(selected.map((policy) => policy.dataset));
    const results = [];

    for (const dataset of datasets ?? []) {
      if (!selectedDatasets.has(dataset))
        results.push({ dataset, status: "skipped" as const, candidateCount: 0, archivedCount: 0, deletedCount: 0 });
    }

    for (const policy of selected) {
      try {
        await recheck();
        const result = await this.runPolicy(
          policy.dataset,
          runType,
          startedByUserId,
          guards?.find((g) => g.dataset === policy.dataset),
        );
        await recheck();
        results.push({
          dataset: policy.dataset,
          runId: result?.runId,
          status: result ? ("completed" as const) : ("skipped" as const),
          candidateCount: result?.candidateCount ?? 0,
          archivedCount: result?.archivedCount ?? 0,
          deletedCount: result?.deletedCount ?? 0,
        });
      } catch (error) {
        if (guards) {
          await recheck();
          if ((error as { statusCode?: number })?.statusCode === 403) throw error;
        }
        results.push({
          dataset: policy.dataset,
          status: "failed" as const,
          candidateCount: 0,
          archivedCount: 0,
          deletedCount: 0,
          errorMessage: guards
            ? "Lifecycle archive interrupted"
            : error instanceof Error
              ? error.message
              : String(error),
        });
      }
    }

    await recheck();
    return {
      items: results,
      completedCount: results.filter((result) => result.status === "completed").length,
      failedCount: results.filter((result) => result.status === "failed").length,
      skippedCount: results.filter((result) => result.status === "skipped").length,
    };
  }

  public async runScheduledPolicies(): Promise<void> {
    await this.initialize();
    if (!env.integrations.objectStorage.archive.enabled) {
      logger.info("Data lifecycle archive skipped because OSS is not configured");
      return;
    }
    const policies = await this.repository.listLifecyclePolicies();
    for (const policy of policies)
      if (policy.enabled)
        try {
          await this.runPolicy(policy.dataset, "scheduled");
        } catch (error) {
          logger.error("Scheduled data lifecycle run failed", { dataset: policy.dataset, error: String(error) });
        }
  }

  private async legacyLifecycleRead(request: TypedRequest) {
    const principal = getIamPrincipal(request);
    if (
      !principal ||
      request.oauthAccessToken ||
      principal.subjectUserId !== principal.principalUserId ||
      !["legacy", "shadow"].includes(env.security.iamAuthorizationMode) ||
      !(
        await this.permissions.checkUserPermissions(
          principal.subjectUserId,
          [Permission.SYSTEM_DATA_LIFECYCLE_MANAGE],
          { assumedRoleSessionId: principal.roleSessionId },
        )
      ).hasPermission
    )
      throw iamAccountDenied();
  }
  private async shadowLifecycleRead(read: () => Promise<unknown>) {
    if (env.security.iamAuthorizationMode !== "shadow") return;
    try {
      await read();
    } catch {
      getLogger("LifecycleHistoryIam", LogCategory.SECURITY).warn("Lifecycle history IAM shadow evaluation failed", {
        reason: "iam-evaluation-denied-or-unavailable",
      });
    }
  }
  public async listRunsRequest(page: number, pageSize: number, request: TypedRequest) {
    if (env.security.iamAuthorizationMode === "enforce") return this.iamHistory.listRuns(page, pageSize, request);
    await this.legacyLifecycleRead(request);
    await this.shadowLifecycleRead(() => this.iamHistory.listRuns(page, pageSize, request, false));
    return this.listRuns(page, pageSize);
  }
  public async listArtifactsRequest(runId: string, page: number, pageSize: number, request: TypedRequest) {
    if (env.security.iamAuthorizationMode === "enforce")
      return this.iamHistory.listArtifacts(runId, page, pageSize, request);
    await this.legacyLifecycleRead(request);
    await this.shadowLifecycleRead(() => this.iamHistory.listArtifacts(runId, page, pageSize, request, false));
    return this.listArchiveArtifacts(runId, page, pageSize);
  }

  public listRuns(page: number, pageSize: number) {
    return this.repository.listLifecycleRuns(page, pageSize);
  }

  public listArchiveArtifacts(runId: string, page: number, pageSize: number) {
    return this.repository.listArchiveArtifacts(runId, page, pageSize);
  }

  public async getArchiveDownloadRequest(artifactId: string, request: TypedRequest) {
    if (env.security.iamAuthorizationMode === "enforce") {
      const guard = await this.iamDownloads.prepare(artifactId, request);
      if (!guard) throw iamAccountDenied();
      return this.getArchiveDownloadInfo(artifactId, guard);
    }
    await this.legacyLifecycleRead(request);
    await this.shadowLifecycleRead(() => this.iamDownloads.prepare(artifactId, request, false));
    return this.getArchiveDownloadInfo(artifactId);
  }
  public async getArchiveDownloadInfo(artifactId: string, guard?: LifecycleDownloadGuard) {
    if (guard) {
      if (guard.artifact.id !== artifactId) throw iamAccountDenied();
      await guard.recheck();
    }
    if (!env.integrations.objectStorage.archive.enabled)
      throw new BadRequestError("Archive OSS is not configured", undefined, {
        messageKey: "dataLifecycle.archiveOssNotConfigured",
      });
    const artifact = guard ? guard.artifact : await this.repository.getArchiveArtifact(artifactId);
    if (!artifact || artifact.deletedAt)
      throw new NotFoundError("Archive artifact not found", undefined, {
        messageKey: "dataLifecycle.artifactNotFound",
      });
    const client = this.getOssClient();
    const head = (await client.head(artifact.objectKey)) as {
      res?: { headers?: Record<string, string | string[] | undefined> };
    };
    if (guard) await guard.recheck();
    const headers = head.res?.headers ?? {};
    const storageClass = String(headers["x-oss-storage-class"] ?? "").toLowerCase();
    const restoreHeader = String(headers["x-oss-restore"] ?? "");
    const needsRestore = ["archive", "coldarchive", "deepcoldarchive"].includes(storageClass);

    if (needsRestore && !/ongoing-request="false"/i.test(restoreHeader)) {
      if (/ongoing-request="true"/i.test(restoreHeader))
        return {
          url: null,
          expiresInSeconds: 0,
          restoreRequired: true,
          restoreStatus: "in-progress" as const,
        };

      const restoreType =
        storageClass === "coldarchive"
          ? "ColdArchive"
          : storageClass === "deepcoldarchive"
            ? "DeepColdArchive"
            : "Archive";
      const restore = client.restore.bind(client) as unknown as (
        name: string,
        options: { type: string },
      ) => Promise<unknown>;
      if (guard) await guard.recheck();
      await restore(artifact.objectKey, { type: restoreType });
      if (guard) await guard.recheck();
      return {
        url: null,
        expiresInSeconds: 0,
        restoreRequired: true,
        restoreStatus: "requested" as const,
      };
    }

    if (guard) await guard.recheck();
    const url = client.signatureUrl(artifact.objectKey, { expires: 300, method: "GET" });
    if (guard) await guard.recheck();
    return {
      url,
      expiresInSeconds: 300,
      restoreRequired: false,
      restoreStatus: "ready" as const,
    };
  }

  public async deleteExpiredArtifacts(): Promise<number> {
    if (!env.integrations.objectStorage.archive.enabled) return 0;
    const artifacts = await this.repository.listExpiredArchiveArtifacts(new Date());
    let deleted = 0;
    for (const artifact of artifacts)
      try {
        await this.getOssClient().delete(artifact.objectKey);
        await this.repository.markArchiveArtifactDeleted(artifact.id);
        deleted += 1;
      } catch (error) {
        logger.error("Failed to delete expired archive artifact", { artifactId: artifact.id, error: String(error) });
      }
    return deleted;
  }

  private cutoff(days: number): Date {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }

  private async countCandidates(dataset: DataLifecycleDataset, cutoffAt: Date): Promise<number> {
    return dataset === SERVER_LOG_DATASET
      ? (await this.listServerLogCandidates(cutoffAt)).length
      : this.repository.countDatasetBefore(dataset, cutoffAt);
  }

  private candidateSummary(
    dataset: Exclude<DataLifecycleDataset, typeof SERVER_LOG_DATASET>,
    record: Record<string, unknown>,
  ) {
    switch (dataset) {
      case "api_logs":
        return `${candidateSummaryValue(record.method)} ${candidateSummaryValue(record.path)} · ${candidateSummaryValue(record.statusCode)} · ${candidateSummaryValue(record.requestID)}`;
      case "business_logs":
        return `${candidateSummaryValue(record.operationType)} · ${candidateSummaryValue(record.operationCategory)} · ${candidateSummaryValue(record.description)}`;
      case "notification_logs":
        return `${candidateSummaryValue(record.eventType)} · ${candidateSummaryValue(record.title)} · ${candidateSummaryValue(record.deliveryStatus)}`;
      case "track_events":
        return `${candidateSummaryValue(record.eventType)} · ${candidateSummaryValue(record.name)} · ${candidateSummaryValue(record.page)}`;
      case "heatmap_points":
        return `${candidateSummaryValue(record.pointType)} · ${candidateSummaryValue(record.page)} · ${candidateSummaryValue(record.sessionId)}`;
      case "ai_request_logs":
        return `${candidateSummaryValue(record.model)} · ${candidateSummaryValue(record.username)} · ${candidateSummaryValue(record.statusCode)} · ${candidateSummaryValue(record.requestId)}`;
      case "relay_usages":
        return `${candidateSummaryValue(record.method)} ${candidateSummaryValue(record.path)} · ${candidateSummaryValue(record.statusCode)} · ${candidateSummaryValue(record.totalTokens)}`;
      case "monthly_pass_usages":
        return `${candidateSummaryValue(record.model)} · ${candidateSummaryValue(record.channelName)} · ${candidateSummaryValue(record.coveredTokens)}`;
      default:
        return "-";
    }
  }

  private listServerLogCandidates(cutoffAt: Date) {
    return expiredServerLogFiles(serverLogDirectory(env.runtime), cutoffAt, Boolean(env.runtime.logging?.nodeId));
  }

  private async readServerLogCandidate(filePath: string): Promise<Buffer> {
    if (!env.runtime.logging?.nodeId) return fs.readFile(filePath);
    const file = await openServerLogFile(filePath);
    if (!file) throw new Error("Shared log file no longer available");
    return file.readFile().finally(() => file.close());
  }

  private async archiveServerLogs(input: {
    policy: { id: string; archiveRetentionDays: number | null; enabled: boolean; hotRetentionDays: number };
    run: { id: string };
    candidateCount: number;
    cutoffAt: Date;
    guard?: LifecycleExecutionGuard;
  }) {
    let archivedCount = 0;
    let deletedCount = 0;
    try {
      await input.guard?.recheck();
      const candidates = await this.listServerLogCandidates(input.cutoffAt);
      const client = this.getOssClient();
      for (const [index, candidate] of candidates.entries()) {
        await input.guard?.recheck();
        const source = await this.readServerLogCandidate(candidate.path);
        const objectKey = this.objectKey(SERVER_LOG_DATASET, input.run.id, input.cutoffAt, index, candidate.name);
        await input.guard?.recheck();
        const { sha256, byteSize } = await createVerifiedArchiveObject(
          client,
          objectKey,
          source,
          !candidate.name.endsWith(".gz"),
        );
        await input.guard?.recheck();

        const artifactInput = {
          lifecycleRunId: input.run.id,
          dataset: SERVER_LOG_DATASET,
          objectKey,
          sha256,
          recordCount: 1,
          byteSize: BigInt(byteSize),
          expiresAt:
            input.policy.archiveRetentionDays == null
              ? null
              : new Date(Date.now() + input.policy.archiveRetentionDays * 24 * 60 * 60 * 1000),
        };
        if (input.guard) await this.iamExecution.repository.commitArchive(input.guard, artifactInput, []);
        else await this.repository.createArchiveArtifact(artifactInput);
        archivedCount += 1;
        // Remove only the verified source. Shared files are re-read even in legacy IAM mode.
        if (input.guard || env.runtime.logging?.nodeId) {
          await input.guard?.recheck();
          const current = await this.readServerLogCandidate(candidate.path);
          if (!source.equals(current)) {
            if (input.guard) throw iamAccountDenied();
            throw new Error("Shared log changed while being archived; source retained");
          }
          await input.guard?.recheck();
        }
        await fs.unlink(candidate.path);
        if (input.guard) await this.iamExecution.repository.recordExternalDeletion(input.guard, input.run.id);
        deletedCount += 1;
        if (!input.guard)
          await this.repository.updateLifecycleRun(input.run.id, {
            candidateCount: input.candidateCount,
            archivedCount,
            deletedCount,
          });
      }

      if (input.guard) {
        await input.guard.recheck();
        await this.iamExecution.repository.complete(input.guard, input.run.id);
        await input.guard.recheck();
      } else {
        await this.repository.updateLifecycleRun(input.run.id, {
          candidateCount: input.candidateCount,
          archivedCount,
          deletedCount,
          runStatus: "completed",
          completedAt: new Date(),
        });
        await this.repository.updateLifecyclePolicy(SERVER_LOG_DATASET, {
          enabled: input.policy.enabled,
          hotRetentionDays: input.policy.hotRetentionDays,
          lastRunAt: new Date(),
        });
      }
      return { runId: input.run.id, candidateCount: input.candidateCount, archivedCount, deletedCount };
    } catch (error) {
      if (input.guard) return this.failExecution(input.guard, input.run.id, error);
      const message = error instanceof Error ? error.message : String(error);
      await this.repository.updateLifecycleRun(input.run.id, {
        candidateCount: input.candidateCount,
        archivedCount,
        deletedCount,
        runStatus: "failed",
        errorMessage: message,
        completedAt: new Date(),
      });
      throw error;
    }
  }

  private objectKey(
    dataset: DataLifecycleDataset,
    runId: string,
    cutoffAt: Date,
    batchNumber: number,
    fileName?: string,
  ): string {
    const month = cutoffAt.toISOString().slice(0, 7);
    const prefix = env.integrations.objectStorage.archive.prefix;
    if (fileName) {
      const safeFileName = fileName.replace(/[^A-Za-z0-9._-]/g, "_");
      return `${prefix}/${dataset}/${month}/${runId}-${batchNumber}-${safeFileName.replace(/\.log$/, ".log.gz")}`;
    }
    return `${prefix}/${dataset}/${month}/${runId}-${batchNumber}.ndjson.gz`;
  }

  private getOssClient(): OSS {
    if (this.ossClient) return this.ossClient;
    this.ossClient = createObjectStorageClient(env.integrations.objectStorage.archive, "archive");
    return this.ossClient;
  }
}
