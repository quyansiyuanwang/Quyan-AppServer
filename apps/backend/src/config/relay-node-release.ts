import { randomUUID } from "node:crypto";
import type { Environment } from "./env";
import { withAuthenticatedNodeRedis } from "./relay-node-redis";

const RELEASE_LEASE_KEY = "relay:primary-release:v1";
const LEASE_DURATION_MS = 45_000;
const RENEW_INTERVAL_MS = 10_000;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const LEASE_MEMBER = /^([0-9a-f]{40}):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:(ready|starting)$/;

// Score against Redis's clock so independent hosts cannot disagree about expiry.
const REDIS_CLOCK = `
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
`;
const READ_ACTIVE_LEASES = `${REDIS_CLOCK}
  return redis.call('ZRANGEBYSCORE', KEYS[1], '(' .. now, '+inf')
`;
const RENEW_LEASE = `
  redis.replicate_commands()
  ${REDIS_CLOCK}
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
  redis.call('ZREM', KEYS[1], ARGV[1])
  redis.call('ZADD', KEYS[1], now + tonumber(ARGV[3]), ARGV[2])
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
  return 1
`;

function createLeaseStore(config: Environment["redis"]) {
  return {
    read: () => withAuthenticatedNodeRedis(config, (client) => client.eval(READ_ACTIVE_LEASES, 1, RELEASE_LEASE_KEY)),
    renew: (oldMember: string, member: string) =>
      withAuthenticatedNodeRedis(config, (client) =>
        client.eval(RENEW_LEASE, 1, RELEASE_LEASE_KEY, oldMember, member, LEASE_DURATION_MS),
      ),
    remove: (members: string[]) =>
      withAuthenticatedNodeRedis(config, (client) => client.zrem(RELEASE_LEASE_KEY, ...members)),
  };
}

export async function assertPrimaryReleaseMatches(
  config: Environment["redis"],
  relaySha: string,
  { read }: Pick<ReturnType<typeof createLeaseStore>, "read"> = createLeaseStore(config),
): Promise<void> {
  if (!COMMIT_SHA.test(relaySha)) throw new Error("Relay build is missing its full release SHA; rebuild the release");
  let leases: unknown;
  try {
    leases = await read();
  } catch {
    throw new Error("Relay could not read the primary release status from shared Redis");
  }
  if (!Array.isArray(leases) || !leases.length)
    throw new Error("Relay found no live primary release; deploy and start the primary first");

  let ready = false;
  for (const lease of leases) {
    const member = typeof lease === "string" ? LEASE_MEMBER.exec(lease) : null;
    if (!member) throw new Error("Relay could not verify the primary build SHA");
    if (member[1] !== relaySha)
      throw new Error(
        `Relay release mismatch: local ${relaySha}, primary ${member[1]}; wait for the rollout or deploy the matching release`,
      );
    ready ||= member[2] === "ready";
  }
  if (!ready) throw new Error("Relay found the matching primary release but it is not ready yet");
}

/** One lease per primary worker: mixed PM2 releases stay visible until the old worker drains. */
export function createPrimaryReleaseHeartbeat(
  config: Environment["redis"],
  sha: string,
  warn: (message: string) => void,
  { renew, remove }: Pick<ReturnType<typeof createLeaseStore>, "renew" | "remove"> = createLeaseStore(config),
) {
  const memberId = `${COMMIT_SHA.test(sha) ? sha : "unknown"}:${randomUUID()}`;
  const startingMember = `${memberId}:starting`;
  const readyMember = `${memberId}:ready`;
  let ready = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let publishing = Promise.resolve();

  function publish(requireRegistration = false) {
    publishing = publishing.then(async () => {
      if (stopped) return;
      try {
        await renew(startingMember, ready ? readyMember : startingMember);
      } catch {
        if (requireRegistration) throw new Error("Primary could not register its release in shared Redis");
        warn("Primary release heartbeat failed; Relay startup may be blocked");
      }
    });
    return publishing;
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => void publish().then(schedule), RENEW_INTERVAL_MS);
    timer.unref();
  }

  return {
    async start() {
      await publish(true);
      schedule();
    },
    markReady() {
      ready = true;
      return publish();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await publishing;
      try {
        await remove([startingMember, readyMember]);
      } catch {
        warn("Primary release heartbeat cleanup failed; the lease will expire");
      }
    },
  };
}
