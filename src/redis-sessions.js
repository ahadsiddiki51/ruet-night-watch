import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Bank } from "./bank.js";
import { error, normalizeEvent, validate } from "./protocol.js";
import { hasUnknownAccount, payloadKey } from "./sessions.js";

const retentionSeconds = 7 * 24 * 60 * 60;

// Register deliveries independently so a burst does not have to compete to rewrite the ledger.
const enqueueScript = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  if ARGV[3] == '' then return 0 end
  redis.call('HSET', KEYS[1], 'snapshot', ARGV[3], 'next', 1)
end
if tonumber(redis.call('HGET', KEYS[1], 'next')) > tonumber(ARGV[1]) then return 0 end
if redis.call('HSETNX', KEYS[1], 'p:' .. ARGV[1], ARGV[2]) == 1 then
  redis.call('HINCRBY', KEYS[1], 'revision', 1)
  redis.call('EXPIRE', KEYS[1], ARGV[4])
end
return 1
`;

// Any new delivery invalidates the read used to decide that a gap has expired.
const commitScript = `
if redis.call('HGET', KEYS[1], 'revision') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'snapshot', ARGV[2], 'next', ARGV[3])
redis.call('HINCRBY', KEYS[1], 'revision', 1)
for i = 5, #ARGV do redis.call('HDEL', KEYS[1], 'p:' .. ARGV[i]) end
redis.call('EXPIRE', KEYS[1], ARGV[4])
return 1
`;

export function createRedisStore({ url, token, fetchCommand = fetch }) {
  if (!url || !token) throw new Error("Upstash Redis REST URL and token are required");

  async function command(args) {
    const response = await fetchCommand(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw new Error("Redis request failed with HTTP " + response.status);
    const { result, error: message } = await response.json();
    if (message) throw new Error("Redis could not process the session command");
    return result;
  }

  return {
    async read(key) {
      const fields = await command(["HGETALL", key]);
      if (!fields?.length) return null;
      const values = new Map();
      for (let i = 0; i < fields.length; i += 2) values.set(fields[i], fields[i + 1]);
      const pending = new Map();
      for (const [field, value] of values) {
        if (field.startsWith("p:")) pending.set(Number(field.slice(2)), JSON.parse(value));
      }
      return { snapshot: JSON.parse(values.get("snapshot")), revision: values.get("revision"), pending };
    },
    enqueue(key, seq, entry, initial) {
      return command(["EVAL", enqueueScript, 1, key, seq, JSON.stringify(entry),
        initial ? JSON.stringify(initial) : "", retentionSeconds]);
    },
    commit(key, revision, snapshot, completed) {
      return command(["EVAL", commitScript, 1, key, revision, JSON.stringify(snapshot),
        snapshot.next, retentionSeconds, ...completed]);
    },
  };
}

export function createRedisDecider(store, compiler, namespace = "night-watch") {
  return async (event) => {
    const arrival = Date.now();
    const problem = validate(event);
    if (problem) return error(400, problem);
    const key = namespace + ":" + event.session_id;
    const digest = createHash("sha256").update(payloadKey(event)).digest("hex");
    let registered = false;
    while (Date.now() - arrival < 7400) {
      const saved = await store.read(key);
      const cached = saved?.snapshot.processed[event.seq];
      if (cached) return cached.digest === digest ? cached.response : error(409, "PAYLOAD_MISMATCH");

      let initial;
      if (!saved) {
        if (event.type !== "SESSION_START") return error(400, "UNKNOWN_SESSION");
        initial = {
          next: 1, gapTimeout: event.config.gap_timeout_ms, processed: {},
          bank: new Bank(event.config, compiler).snapshot(),
        };
      } else if (event.seq < saved.snapshot.next) {
        return error(409, "STALE_SEQ");
      }

      const sameSlot = saved?.pending.get(event.seq);
      if (sameSlot && sameSlot.digest !== digest) return error(409, "PAYLOAD_MISMATCH");
      if (!sameSlot && !registered) {
        const balances = new Map((saved?.snapshot ?? initial).bank.balances);
        if (hasUnknownAccount(event, balances)) return error(400, "UNKNOWN_ACCOUNT");
        await store.enqueue(key, event.seq, { event: normalizeEvent(event), digest, arrival }, initial);
        registered = true;
        continue;
      }
      if (!saved || !sameSlot) {
        await delay(30);
        continue;
      }

      const { snapshot, pending, revision } = saved;
      if (!pending.has(snapshot.next)) {
        let oldest = Infinity;
        let lowest = Infinity;
        for (const [seq, entry] of pending) {
          oldest = Math.min(oldest, entry.arrival);
          lowest = Math.min(lowest, seq);
        }
        const remaining = snapshot.gapTimeout - (Date.now() - oldest);
        if (remaining > 0) {
          await delay(Math.min(100, remaining));
          continue;
        }
        snapshot.next = lowest;
      }

      const bank = Bank.restore(snapshot.bank, compiler);
      const completed = [];
      while (pending.has(snapshot.next)) {
        const entry = pending.get(snapshot.next);
        const response = await bank.process(entry.event);
        snapshot.processed[snapshot.next] = { digest: entry.digest, response };
        completed.push(snapshot.next++);
      }
      snapshot.bank = bank.snapshot();
      const committed = await store.commit(key, revision, snapshot, completed);
      if (committed && snapshot.processed[event.seq]) return snapshot.processed[event.seq].response;
      if (!committed) await delay(15 + Math.random() * 30);
    }
    throw new Error("Timed out waiting for shared session state");
  };
}
