import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Bank } from "./bank.js";
import { error, isMoney, normalizeEvent, validate } from "./protocol.js";
import { payloadKey } from "./sessions.js";

const sessionTtlSeconds = 7 * 24 * 60 * 60;
const timestamp = `
local function now()
  local time = redis.call('TIME')
  return tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
end
`;

// Write the event, its arrival time, and its identity in one transaction.
const enqueue = timestamp + `
local state, sequences, arrivals = KEYS[1], KEYS[2], KEYS[3]
local seq, digest, event, gap, initial, accounts, required, ttl = unpack(ARGV)
local next = redis.call('HGET', state, 'next')
if not next then
  if initial == '' then return {'error', 400, 'UNKNOWN_SESSION'} end
  next = '1'
  redis.call('HSET', state, 'next', next, 'bank', initial, 'gap', gap)
  for _, account in ipairs(cjson.decode(accounts)) do
    redis.call('HSET', state, 'account:' .. account, '1')
  end
end
local previous = redis.call('HGET', state, 'digest:' .. seq)
if previous then
  if previous ~= digest then return {'error', 409, 'PAYLOAD_MISMATCH'} end
  local answer = redis.call('HGET', state, 'response:' .. seq)
  if answer then return {'response', answer} end
  return {'pending'}
end
if tonumber(seq) < tonumber(next) then return {'error', 409, 'STALE_SEQ'} end
for _, account in ipairs(cjson.decode(required)) do
  if redis.call('HEXISTS', state, 'account:' .. account) == 0 then
    return {'error', 400, 'UNKNOWN_ACCOUNT'}
  end
end
redis.call('HSET', state, 'digest:' .. seq, digest, 'event:' .. seq, event)
redis.call('ZADD', sequences, seq, seq)
redis.call('ZADD', arrivals, now(), seq)
for i = 1, 3 do redis.call('EXPIRE', KEYS[i], ttl) end
return {'pending'}
`;

// A request may process a contiguous batch on behalf of other callers.
const claim = timestamp + `
local state, sequences, arrivals, lease = unpack(KEYS)
local wanted, token = unpack(ARGV)
local answer = redis.call('HGET', state, 'response:' .. wanted)
if answer then return {'response', answer} end
if redis.call('EXISTS', lease) == 1 then return {'wait', 75} end
local candidates = redis.call('ZRANGE', sequences, 0, 31)
local first = tonumber(candidates[1])
if not first then return {'error', 500, 'INTERNAL_ERROR'} end
local next = tonumber(redis.call('HGET', state, 'next'))
if first > next then
  local arrival = redis.call('ZRANGE', arrivals, 0, 0, 'WITHSCORES')
  local remaining = tonumber(arrival[2]) + tonumber(redis.call('HGET', state, 'gap')) - now()
  if remaining > 0 then return {'wait', math.min(remaining, 100)} end
  redis.call('HSET', state, 'next', candidates[1])
end
redis.call('SET', lease, token, 'PX', 3500)
local batch = {'batch', redis.call('HGET', state, 'bank')}
for offset, seq in ipairs(candidates) do
  if tonumber(seq) ~= first + offset - 1 then break end
  batch[#batch + 1] = redis.call('HGET', state, 'event:' .. seq)
end
return batch
`;

// Persist answers and ledger state atomically. An expired worker cannot overwrite a newer owner.
const finish = `
local state, sequences, arrivals, lease = unpack(KEYS)
local token, next, bank, results = unpack(ARGV)
if redis.call('GET', lease) ~= token then return 0 end
for _, entry in ipairs(cjson.decode(results)) do
  local seq, response = unpack(entry)
  redis.call('HSET', state, 'response:' .. seq, response)
  redis.call('HDEL', state, 'event:' .. seq)
  redis.call('ZREM', sequences, seq)
  redis.call('ZREM', arrivals, seq)
end
redis.call('HSET', state, 'next', next, 'bank', bank)
redis.call('DEL', lease)
return 1
`;

export function createRedisDecider(command, compiler) {
  return async (event) => {
    const problem = validate(event);
    if (problem) return error(400, problem);

    const hash = createHash("sha256").update(event.session_id).digest("hex");
    const base = `night-watch:v1:{${hash}}`;
    const keys = [base, `${base}:sequences`, `${base}:arrivals`, `${base}:lease`];
    const deadline = AbortSignal.timeout(7400);
    const evalScript = (script, args) => command(["EVAL", script, keys.length, ...keys, ...args], deadline);
    const initial = event.type === "SESSION_START" ? new Bank(event.config, compiler).snapshot() : undefined;
    const required = isMoney(event.type) ? [event.account_id] : [];
    if (event.type === "TRANSFER" && event.rail === "INTERNAL") required.push(event.counterparty.account_id);
    const digest = createHash("sha256").update(payloadKey(event)).digest("hex");
    const seq = String(event.seq);
    let result = await evalScript(enqueue, [
      seq, digest, JSON.stringify(normalizeEvent(event)), String(initial ? event.config.gap_timeout_ms : 0),
      initial ? JSON.stringify(initial) : "", JSON.stringify(initial ? event.config.accounts.map(({ account_id }) => account_id) : []),
      JSON.stringify(required), String(sessionTtlSeconds),
    ]);
    const token = randomUUID();
    for (;;) {
      const [kind, value, ...rest] = result;
      if (kind === "error") return error(value, rest[0]);
      if (kind === "response") return JSON.parse(value);
      if (kind === "wait") await delay(value, undefined, { signal: deadline });
      if (kind === "batch") {
        const bank = Bank.restore(JSON.parse(value), compiler);
        const replies = [];
        let last;
        for (const json of rest) {
          last = JSON.parse(json);
          replies.push([String(last.seq), JSON.stringify(await bank.process(last))]);
        }
        const committed = await evalScript(finish, [token, String(last.seq + 1), JSON.stringify(bank.snapshot()), JSON.stringify(replies)]);
        const own = committed && replies.find(([current]) => current === seq);
        if (own) return JSON.parse(own[1]);
      }
      result = await evalScript(claim, [seq, token]);
    }
  };
}

export function redisCommandFromEnv(env = process.env) {
  const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("Redis REST storage is not configured");
  return async (command, signal) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command), signal,
    });
    if (!response.ok) throw new Error(`Redis REST request failed with HTTP ${response.status}`);
    const body = await response.json();
    if (body.error) throw new Error("Redis rejected a session operation");
    return body.result;
  };
}
