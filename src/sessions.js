import { performance } from "node:perf_hooks";
import { Bank } from "./bank.js";
import { error, isMoney, normalizeEvent, validate } from "./protocol.js";

// JSON objects are unordered. Array order and actual field values still matter.
export function payloadKey(value) {
  if (Array.isArray(value)) return "[" + value.map(payloadKey).join(",") + "]";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return "{" + Object.keys(value).sort()
    .map((key) => JSON.stringify(key) + ":" + payloadKey(value[key])).join(",") + "}";
}

export function hasUnknownAccount(event, balances) {
  return isMoney(event.type) && (
    !balances.has(event.account_id)
    || (event.type === "TRANSFER" && event.rail === "INTERNAL"
      && !balances.has(event.counterparty.account_id))
  );
}

class Night {
  next = 1;
  pending = new Map();
  processed = new Map();
  draining = false;
  timer;

  constructor(config, compiler) {
    this.bank = new Bank(config, compiler);
    this.gapTimeout = config.gap_timeout_ms;
  }

  submit(event) {
    const key = payloadKey(event);
    const existing = this.processed.get(event.seq) ?? this.pending.get(event.seq);
    if (existing) {
      return existing.key === key ? existing.response : error(409, "PAYLOAD_MISMATCH");
    }
    if (event.seq < this.next) return error(409, "STALE_SEQ");
    if (hasUnknownAccount(event, this.bank.balances)) return error(400, "UNKNOWN_ACCOUNT");

    const entry = { event: normalizeEvent(event), key, arrival: performance.now() };
    entry.response = new Promise((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
    });
    this.pending.set(event.seq, entry);
    void this.drain();
    return entry.response;
  }

  async drain() {
    if (this.draining) return;
    this.draining = true;
    clearTimeout(this.timer);

    try {
      while (this.pending.size > 0) {
        const entry = this.pending.get(this.next);
        if (!entry) {
          let firstSequence = Infinity;
          let firstArrival = Infinity;
          for (const [seq, waiting] of this.pending) {
            firstSequence = Math.min(firstSequence, seq);
            firstArrival = Math.min(firstArrival, waiting.arrival);
          }
          const remaining = this.gapTimeout - (performance.now() - firstArrival);
          if (remaining > 0) {
            this.timer = setTimeout(() => void this.drain(), Math.ceil(remaining));
            return;
          }
          this.next = firstSequence;
          continue;
        }

        try {
          const result = await this.bank.process(entry.event);
          this.processed.set(this.next, { key: entry.key, response: result });
          entry.resolve(result);
        } catch (cause) {
          entry.reject(cause);
        }
        this.pending.delete(this.next);
        this.next++;
      }
    } finally {
      this.draining = false;
    }
  }
}

export function createDecider(compiler) {
  const sessions = new Map();
  return async (event) => {
    const problem = validate(event);
    if (problem) return error(400, problem);
    let session = sessions.get(event.session_id);
    if (!session) {
      if (event.type !== "SESSION_START") return error(400, "UNKNOWN_SESSION");
      session = new Night(event.config, compiler);
      sessions.set(event.session_id, session);
    }
    return session.submit(event);
  };
}
