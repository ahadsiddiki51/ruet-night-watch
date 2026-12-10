import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const configuredUrl = process.env.NIGHT_WATCH_TEST_URL;
let server;
let base;
if (configuredUrl) {
  base = new URL(configuredUrl);
  assert.equal(base.protocol, "https:", "Provide the public HTTPS base URL");
} else {
  const { createApp } = await import("../src/server.js");
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  base = new URL("http://127.0.0.1:" + server.address().port);
}

const customer = {
  id: "QA-CUSTOMER", segment: "BUSINESS", age_band: "36-45", account_age_days: 800,
  last_active_days: 1, avg_monthly_out: 80000, home_geo: "Rajshahi",
};
const session = (label) => "release-qa-" + label + "-" + randomUUID();
const stamp = (seq) => "2026-12-10T23:30:" + String(seq).padStart(2, "0") + "+06:00";
const event = (session_id, seq, type, fields) => ({
  session_id, seq, type, ts: stamp(seq), received_at: stamp(seq), ...fields,
});
const rules = { version: "qa-start", default: { decision: "APPROVE", reason: "NONE" }, rules: [] };
const start = (id, balance) => event(id, 1, "SESSION_START", { config: {
  night_start: stamp(0), night_end: "2026-12-11T03:00:00+06:00", hold_capacity_per_hour: 2, gap_timeout_ms: 1500,
  accounts: [{ account_id: "QA-ACCOUNT", customer_id: customer.id, balance }], rules,
} });
const payment = (id, seq, amount) => event(id, seq, "BILL_PAY", {
  customer, amount, account_id: "QA-ACCOUNT", biller_category: "ELECTRICITY",
});
const timings = [];
async function request(path, data) {
  const started = performance.now();
  const result = await fetch(new URL(path, base), {
    method: data === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(8000),
  });
  const body = await result.json();
  const elapsed = performance.now() - started;
  timings.push(elapsed);
  return { status: result.status, body, elapsed };
}
const decide = (payload) => request("/decide", payload);
const result = ({ status, body }) => ({ status, body });
const pass = (message) => console.log("PASS " + message);

try {
  const health = await request("/health");
  assert.deepEqual(result(health), { status: 200, body: { status: "ok" } });
  pass("GET /health returns the documented JSON");

  const burstNight = session("burst");
  const gapNight = session("gap");
  const ruleNight = session("update");
  for (const response of await Promise.all([decide(start(burstNight, 96)), decide(start(gapNight, 200)), decide(start(ruleNight, 200))])) {
    assert.equal(response.status, 200);
    assert.equal(response.body.decision, "ACK");
  }

  const missing = decide(payment(gapNight, 3, 10));
  const original = payment(ruleNight, 2, 30);
  const invalid = await decide({ ...original, amount: 0 });
  assert.deepEqual(result(invalid), { status: 400, body: { error: "INVALID_FIELD" } });
  const beforeUpdate = await decide(original);
  assert.equal(beforeUpdate.body.balance_after, 170);
  assert.equal(beforeUpdate.body.decision, "APPROVE");

  const replacement = {
    ...rules, version: "qa-replacement",
    rules: [{
      id: "QA-HOLD", priority: 1, enabled: true,
      text: "Hold it for the analysts as mule activity when the amount of this payment is 20 Taka or more. Don't check any further rules.",
    }],
  };
  const update = await decide(event(ruleNight, 3, "RULES_UPDATE", { rules: replacement }));
  assert.equal(update.body.decision, "ACK");
  assert.deepEqual(result(await decide(original)), result(beforeUpdate));
  assert.deepEqual(result(await decide({ ...original, amount: 40 })), { status: 409, body: { error: "PAYLOAD_MISMATCH" } });
  const held = await decide(payment(ruleNight, 4, 35));
  assert.equal(held.status, 200);
  assert.equal(held.body.decision, "HOLD");
  assert.equal(held.body.balance_after, 135);
  assert.deepEqual(held.body.reason_codes, ["MULE_ACTIVITY"]);
  assert.deepEqual(held.body.matched_rules, ["QA-HOLD"]);
  pass("invalid event keeps seq available; update applies; exact retry and conflict behave correctly");

  const burst = await Promise.all(Array.from({ length: 30 }, (_, index) => decide(payment(burstNight, 31 - index, 8))));
  for (const [index, response] of burst.reverse().entries()) {
    assert.equal(response.status, 200);
    const approved = index < 12;
    assert.equal(response.body.decision, approved ? "APPROVE" : "DECLINE");
    assert.deepEqual(response.body.reason_codes, [approved ? "NONE" : "INSUFFICIENT_FUNDS"]);
    assert.equal(response.body.balance_after, approved ? 96 - (index + 1) * 8 : 0);
  }
  pass("30 reverse-order concurrent debits settle in sequence without overdrawing");

  const afterGap = await missing;
  assert.equal(afterGap.status, 200);
  assert.equal(afterGap.body.balance_after, 190);
  assert.deepEqual(result(await decide(payment(gapNight, 2, 25))), { status: 409, body: { error: "STALE_SEQ" } });
  pass("missing seq expires and late delivery stays stale; three sessions remained isolated");
  console.log("Requests: " + timings.length + " | Longest: " + Math.round(Math.max(...timings)) + " ms | Limit: 8000 ms");
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
}
