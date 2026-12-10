import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { compileRule } from "../src/compiler.js";
import { createRedisDecider } from "../src/redis-sessions.js";

const { deliveries } = JSON.parse(await readFile(new URL("../problem_set/Night_Watch_Night_0.json", import.meta.url)));
const event = (seq) => deliveries.find((item) => item.event.seq === seq).event;

function testStore() {
  const sessions = new Map();
  return {
    async read(key) {
      return structuredClone(sessions.get(key) ?? null);
    },
    async enqueue(key, seq, entry, initial) {
      const saved = sessions.get(key) ?? { snapshot: initial, revision: 0, pending: new Map() };
      if (seq >= saved.snapshot.next && !saved.pending.has(seq)) {
        saved.pending.set(seq, structuredClone(entry));
        saved.revision++;
        sessions.set(key, saved);
      }
    },
    async commit(key, revision, snapshot, completed) {
      const saved = sessions.get(key);
      if (saved.revision !== revision) return false;
      saved.revision++;
      saved.snapshot = structuredClone(snapshot);
      for (const seq of completed) saved.pending.delete(seq);
      return true;
    },
  };
}

test("independent workers preserve Night 0 ordering, state, and cached responses", async () => {
  const store = testStore();
  const first = createRedisDecider(store, compileRule);
  const second = createRedisDecider(store, compileRule);
  const responses = new Map();
  responses.set(1, await first(event(1)));
  responses.set(2, await second(event(2)));
  const fourth = first(event(4));
  await delay(35);
  responses.set(3, await second(event(3)));
  responses.set(4, await fourth);
  responses.set(5, await first(event(5)));
  responses.set(6, await second(event(6)));
  responses.set(7, await first(event(7)));
  for (const expected of deliveries) {
    const { status, body } = responses.get(expected.event.seq);
    assert.equal(status, expected.status);
    for (const [field, value] of Object.entries(expected.body)) {
      if (field !== "explanation") assert.deepEqual(body[field], value);
    }
  }
  const restarted = createRedisDecider(store, compileRule);
  assert.deepEqual(await restarted(event(6)), responses.get(6));
  assert.deepEqual(await restarted({ ...event(6), amount: 1 }), {
    status: 409, body: { error: "PAYLOAD_MISMATCH" },
  });
});
