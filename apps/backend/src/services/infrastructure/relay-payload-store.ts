import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rmdir, statfs, unlink, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { ApiError, PayloadTooLargeError } from "@/util/errors";
import { RELAY_PAYLOAD_IO, type RelayPayloadBudgets } from "@/config/relay-payload-policy";
import { getLogger, LogCategory } from "@/util/logger";
const logger = getLogger("RelayPayloadStore", LogCategory.SYSTEM);

const storageError = () =>
  new ApiError("Relay temporary storage unavailable", 503, undefined, true, undefined, {
    messageKey: "relayProxy.temporaryStorageUnavailable",
  });
const capacityError = () =>
  new PayloadTooLargeError("Relay body exceeds configured capacity", undefined, {
    messageKey: "errors.payloadTooLarge",
  });

/** Immutable, replayable wire bytes. Readers own references until their streams close. */
export class RelayPayload {
  private references = 1;
  private disposed = false;
  constructor(
    readonly size: number,
    private readonly chunks: Buffer[],
    private readonly file: string | undefined,
    private readonly owner: RelayPayloadStore,
  ) {}
  get onDisk() {
    return Boolean(this.file);
  }
  get length() {
    return this.size;
  }
  retain(): this {
    if (this.disposed) throw storageError();
    this.references++;
    return this;
  }
  open(signal?: AbortSignal): Readable {
    this.retain();
    let stream: Readable;
    try {
      stream = this.file
        ? createReadStream(this.file, { highWaterMark: RELAY_PAYLOAD_IO.chunkBytes, signal })
        : Readable.from(this.chunks, { signal });
    } catch (error) {
      void this.release();
      throw error;
    }
    stream.once("close", () => void this.release());
    return stream;
  }
  async readBuffer(limit: number, signal?: AbortSignal): Promise<Buffer> {
    if (this.size > limit) throw capacityError();
    const chunks: Buffer[] = [];
    for await (const chunk of this.open(signal)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks, this.size);
  }
  async release(): Promise<void> {
    if (this.disposed || --this.references > 0) return;
    this.disposed = true;
    await this.owner.dispose(this, this.file, this.size);
    this.chunks.length = 0;
  }
}

/** Per-process budgets. The directory is private and must reside on a real filesystem. */
export class RelayPayloadStore {
  private memoryBytes = 0;
  private diskBytes = 0;
  private files = 0;
  private directory?: string;
  private starting?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private readonly payloads = new Set<RelayPayload>();
  private readonly ownerId = `${process.pid}-${randomUUID()}`;
  private readonly host = hostname();
  constructor(
    private readonly root: string,
    private readonly budgets: () => RelayPayloadBudgets,
  ) {}
  snapshot() {
    return {
      memoryBytes: this.memoryBytes,
      diskBytes: this.diskBytes,
      files: this.files,
      payloads: this.payloads.size,
    };
  }
  async start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.initialize().catch(() => {
      logger.error("Relay temporary storage initialization failed");
      this.starting = undefined;
      throw storageError();
    });
    return this.starting;
  }
  private async initialize() {
    if (!path.isAbsolute(this.root)) throw storageError();
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw storageError();
    if (process.platform !== "win32" && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
      throw storageError();
    const resolved = await realpath(this.root);
    if (process.platform !== "win32" && resolved !== path.resolve(this.root)) throw storageError();
    if (Number((await statfs(resolved)).type) === 0x01021994) throw storageError();
    this.directory = path.join(resolved, this.ownerId);
    await mkdir(this.directory, { mode: 0o700 });
    await writeFile(path.join(this.directory, "owner.json"), JSON.stringify({ pid: process.pid, host: this.host }), {
      mode: 0o600,
      flag: "wx",
    });
    await this.sweep();
    this.timer = setInterval(
      () => void this.sweep().catch(() => logger.warn("Relay temporary storage sweep failed")),
      RELAY_PAYLOAD_IO.cleanupIntervalMs,
    );
    this.timer.unref();
  }
  async sweep(): Promise<void> {
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\d+-[\da-f-]{36}$/.test(entry.name) || entry.name === this.ownerId) continue;
      const directory = path.join(this.root, entry.name);
      try {
        const owner = JSON.parse(await readFile(path.join(directory, "owner.json"), "utf8"));
        if (
          owner.host !== this.host ||
          !Number.isSafeInteger(owner.pid) ||
          owner.pid <= 0 ||
          !entry.name.startsWith(`${owner.pid}-`)
        )
          continue;
        try {
          process.kill(owner.pid, 0);
          continue;
        } catch (error) {
          if ((error as { code?: string }).code !== "ESRCH") continue;
        }
        const files = await readdir(directory, { withFileTypes: true });
        if (
          files.some(
            (file) => !file.isFile() || (file.name !== "owner.json" && !/^[\da-f-]{36}\.body$/.test(file.name)),
          )
        )
          continue;
        for (const file of files) if (file.name !== "owner.json") await unlink(path.join(directory, file.name));
        await unlink(path.join(directory, "owner.json"));
        await rmdir(directory);
      } catch {
        /* Unknown ownership or concurrent cleanup: leave it untouched. */
      }
    }
  }
  private async reserveDisk(bytes: number) {
    // Reserve synchronously before awaiting filesystem I/O so concurrent writers cannot oversubscribe.
    if (this.diskBytes + bytes > this.budgets().diskBudgetBytes) throw storageError();
    this.diskBytes += bytes;
    try {
      const disk = await statfs(this.directory!);
      if (disk.bavail * disk.bsize - bytes < this.budgets().minFreeDiskBytes) throw storageError();
    } catch (error) {
      this.diskBytes -= bytes;
      throw error;
    }
  }
  async capture(
    source: AsyncIterable<Buffer | string>,
    limit: number,
    signal?: AbortSignal,
    onChunk?: (chunk: Buffer) => void,
  ): Promise<RelayPayload> {
    await this.start();
    signal?.throwIfAborted();
    const abort = () => {
      if (source instanceof Readable) source.destroy(new DOMException("Request aborted", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    const chunks: Buffer[] = [];
    let file: string | undefined;
    let handle: FileHandle | undefined;
    let size = 0;
    let reservedDisk = 0;
    let reservedMemory = 0;
    const write = async (chunk: Buffer) => {
      await this.reserveDisk(chunk.length);
      reservedDisk += chunk.length;
      let offset = 0;
      while (offset < chunk.length) {
        const result = await handle!.write(chunk, offset, chunk.length - offset);
        if (!result.bytesWritten) throw storageError();
        offset += result.bytesWritten;
      }
    };
    try {
      for await (const raw of source) {
        signal?.throwIfAborted();
        const input = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (size + input.length > limit) throw capacityError();
        onChunk?.(input);
        for (let offset = 0; offset < input.length; offset += RELAY_PAYLOAD_IO.chunkBytes) {
          signal?.throwIfAborted();
          const chunk = input.subarray(offset, offset + RELAY_PAYLOAD_IO.chunkBytes);
          if (
            !handle &&
            (size + chunk.length > this.budgets().memoryThresholdBytes ||
              this.memoryBytes + chunk.length > this.budgets().memoryBudgetBytes)
          ) {
            if (this.files >= this.budgets().maxFiles) throw storageError();
            this.files++;
            file = path.join(this.directory!, `${randomUUID()}.body`);
            try {
              handle = await open(file, "wx", 0o600);
            } catch (error) {
              this.files--;
              file = undefined;
              throw error;
            }
            for (const retained of chunks) await write(retained);
            this.memoryBytes -= reservedMemory;
            reservedMemory = 0;
            chunks.length = 0;
          }
          if (handle) await write(chunk);
          else {
            chunks.push(Buffer.from(chunk));
            this.memoryBytes += chunk.length;
            reservedMemory += chunk.length;
          }
          size += chunk.length;
        }
      }
      signal?.throwIfAborted();
      await handle?.close();
      handle = undefined;
      const payload = new RelayPayload(size, chunks, file, this);
      this.payloads.add(payload);
      return payload;
    } catch (error) {
      logger.warn("Relay payload capture failed", this.snapshot());
      await handle?.close().catch(() => {});
      if (file) {
        try {
          await unlink(file);
          this.files--;
          this.diskBytes -= reservedDisk;
        } catch {
          logger.warn("Relay temporary file cleanup deferred", this.snapshot());
        }
      }
      this.memoryBytes -= reservedMemory;
      if (error instanceof ApiError || signal?.aborted) throw error;
      if (
        ["ECONNRESET", "ETIMEDOUT", "ERR_STREAM_PREMATURE_CLOSE", "Z_DATA_ERROR", "Z_BUF_ERROR"].includes(
          (error as { code?: string }).code ?? "",
        )
      )
        throw error;
      throw storageError();
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
  async dispose(payload: RelayPayload, file: string | undefined, size: number) {
    if (!this.payloads.delete(payload)) return;
    if (file) {
      // Failed unlinks remain charged, preventing leaked files from bypassing the disk quota.
      try {
        await unlink(file);
        this.diskBytes -= size;
        this.files--;
      } catch {
        logger.warn("Relay temporary file cleanup deferred", this.snapshot());
      }
    } else this.memoryBytes -= size;
  }
  async close() {
    clearInterval(this.timer);
    if (this.payloads.size || this.files || !this.directory) return;
    await unlink(path.join(this.directory, "owner.json"));
    await rmdir(this.directory);
  }
}
