import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/server.js";
import { createDecider } from "../src/sessions.js";
import { compare } from "../src/rules.js";
import { compileRule } from "../src/compiler.js";
import { readFact } from "../src/facts.js";

const practice = JSON.parse(await readFile(new URL("../problem_set/Night_Watch_Night_0.json", import.meta.url)));
const practiceTransfer = practice.deliveries.find(({ event }) => event.type === "TRANSFER").event;
const ts = (seq) => "2026-12-10T23:00:" + String(seq).padStart(2, "0") + "+06:00";
const event = (session_id, seq, type, fields = {}) => ({
  session_id, seq, type, ts: ts(seq), received_at: ts(seq), ...fields,
});
const defaultRules = { version: "base", default: { decision: "APPROVE", reason: "NONE" }, rules: [] };
const oneRule = (text) => ({
  ...defaultRules, rules: [{ id: "risk", priority: 1, enabled: true, text }],
});
const start = (id, overrides = {}) => event(id, 1, "SESSION_START", {
  config: {
    night_start: ts(1), night_end: "2026-12-11T04:00:00+06:00",
    accounts: [
      { account_id: "A-113", customer_id: "C-113", balance: 100 },
      { account_id: "A-114", customer_id: "C-114", balance: 20 },
    ],
    hold_capacity_per_hour: 1, gap_timeout_ms: 1500, rules: defaultRules, ...overrides,
  },
});
const transfer = (id, seq, fields = {}) => event(id, seq, "TRANSFER", {
  customer: practiceTransfer.customer, account_id: "A-113", amount: 40, rail: "NPSB",
  geo: "Dhaka", device_id: practiceTransfer.device_id, counterparty: practiceTransfer.counterparty, ...fields,
});
const ACK = { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] };
const fakeAst = (decision, fact, op, value, freeze = false) => ({
  when: { fact, op, value }, then: { decision, reason: "ACCOUNT_TAKEOVER", freeze }, stop: false,
});

test("spoken rule groups preserve precedence, exact literals, and missing checks", () => {
  const rule = compileRule('Hold it for the analysts as mule activity when both the transfer rail is one of these: NPSB or RTGS and either the memo contains any of these, ignoring case: "নগদ, Cash", "" or it is not the case that the payee bank is missing or null. Keep checking the rest.');
  assert.deepEqual(rule, {
    when: { all: [
      { fact: "event.rail", op: "in", value: ["NPSB", "RTGS"] },
      { any: [
        { fact: "event.memo", op: "contains_any", value: ["নগদ, Cash", ""] },
        { not: { fact: "event.counterparty.bank", op: "is_missing", value: null } },
      ] },
    ] },
    then: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false }, stop: false,
  });
  const typed = compileRule('If whether the payee is new equals the number 1, decline it as a social engineering scam and don’t check any further rules.');
  assert.deepEqual(typed.when, { fact: "counterparty.is_new", op: "eq", value: 1 });
  const empty = compileRule('If the amount is one of an empty list of values, which is never true, approve it with no fraud reason and keep checking the rest.');
  assert.deepEqual(empty.when, { fact: "event.amount", op: "in", value: [] });
  const unknown = compileRule('If the bank’s risk score is missing or null, approve it with no fraud reason and keep checking the rest.');
  assert.deepEqual(unknown.when, { fact: "unknown", op: "is_missing", value: null });
  const implicitGroup = compileRule('If the payment is a transfer and the merchant category is missing or null, approve it with no fraud reason and keep checking the rest.');
  assert.deepEqual(implicitGroup.when, { all: [
    { fact: "event.type", op: "eq", value: "TRANSFER" },
    { fact: "event.merchant.category", op: "is_missing", value: null },
  ] });
});

test("spoken feature descriptions distinguish scope, filters and current-event inclusion", () => {
  const cases = [
    ["the total amount of outgoing payments from this account in the 30 minutes before this event, including this payment", "f.out_sum_30m_inc"],
    ["the total amount of outgoing payments from this account in the 30 minutes before this event", "f.out_sum_30m"],
    ["the number of distinct sending accounts that made earlier transfers to the same payee in the 60 minutes before this event", "f.payers_60m"],
    ["the number of distinct sending accounts that made earlier transfers to the same payee in the 60 minutes before this event, including this transfer", "f.senders_to_cp_60m"],
    ["the number of failed logins on the same device in the 30 minutes before this event", "f.dev_fail_30m"],
    ["the number of failed logins by this customer in the 30 minutes before this event", "f.failed_logins_30m"],
    ["the maximum card payment on the same card in the 120 minutes before this event, including this payment", "f.card_max_120m"],
    ["the number of card payments of 100 Taka or less on the same card in the 10 minutes before this event", "f.small_card_10m"],
    ["the minutes since the customer saved this payee as a beneficiary", "counterparty.mins_since_beneficiary_add"],
  ];
  for (const [description, fact] of cases) {
    const { when } = compileRule(`If ${description} is no more than 25, hold it for the analysts as card testing and keep checking the rest.`);
    assert.deepEqual(when, { fact, op: "lte", value: 25 }, description);
  }
});

test("HTTP handler matches every graded Night 0 field in wave delivery order", async () => {
  const server = createApp();
  const upstream = process.env.NIGHT_WATCH_TEST_URL;
  function send(url, { method = "GET", body } = {}) {
    if (upstream) {
      return fetch(new URL(url, upstream), {
        method, body, signal: AbortSignal.timeout(8000),
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Promise((resolve) => {
      const request = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
      Object.assign(request, { url, method });
      server.emit("request", request, {
        writeHead(status) { this.status = status; },
        end(payload) { resolve({ status: this.status, json: () => JSON.parse(payload) }); },
      });
    });
  }
  const health = await send("/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });
  const malformed = await send("/decide", { method: "POST", body: "{" });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "MALFORMED_JSON" });

  async function check(seq) {
    const expected = practice.deliveries.find((item) => item.event.seq === seq);
    const response = await send("/decide", {
      method: "POST",
      body: JSON.stringify({ ...expected.event, session_id: sessionId }),
    });
    const body = await response.json();
    assert.equal(response.status, expected.status);
    for (const [field, value] of Object.entries(expected.body)) {
      if (field === "explanation") assert.equal(typeof body.explanation, "string");
      else assert.deepEqual(body[field], value, "seq " + seq + " field " + field);
    }
  }

  const sessionId = "night-0-" + crypto.randomUUID();
  await check(1);
  await check(2);
  const [first, second] = practice.waves[0].order;
  const early = check(first);
  await delay(35);
  await Promise.all([early, check(second)]);
  for (const seq of [5, 6, 7, 6]) await check(seq);
});

test("concurrent debits, in-flight retries and conflicting payloads", async () => {
  const decide = createDecider();
  await decide(start("rush"));
  const third = transfer("rush", 3, { amount: 60 });
  const waiting = decide(third);
  const duplicate = decide(Object.fromEntries(Object.entries(third).reverse()));
  assert.deepEqual(await decide({ ...third, amount: 10 }), {
    status: 409, body: { error: "PAYLOAD_MISMATCH" },
  });
  const second = await decide(transfer("rush", 2, { amount: 60 }));
  assert.equal(second.body.decision, "APPROVE");
  assert.equal(second.body.balance_after, 40);
  const thirdResult = await waiting;
  assert.equal(thirdResult.body.balance_after, 40);
  assert.deepEqual(thirdResult.body.reason_codes, ["INSUFFICIENT_FUNDS"]);
  assert.deepEqual(await duplicate, thirdResult);
  assert.deepEqual(await decide(third), thirdResult);
});

test("invalid deliveries leave their slot usable and expired gaps stay stale", async () => {
  const decide = createDecider();
  assert.deepEqual(await decide(transfer("missing", 2)), { status: 400, body: { error: "UNKNOWN_SESSION" } });
  await decide(start("gap", { gap_timeout_ms: 35 }));
  assert.deepEqual(await decide(transfer("gap", 2, { amount: 0 })), {
    status: 400, body: { error: "INVALID_FIELD" },
  });
  assert.deepEqual(await decide(transfer("gap", 2, { counterparty: { account_id: "A-999", bank: "Bank", name: "Payee", first_seen: null }, rail: "INTERNAL" })), {
    status: 400, body: { error: "UNKNOWN_ACCOUNT" },
  });
  assert.equal((await decide(transfer("gap", 2))).body.balance_after, 60);
  assert.equal((await decide(transfer("gap", 5))).body.balance_after, 20);
  assert.deepEqual(await decide(transfer("gap", 3)), { status: 409, body: { error: "STALE_SEQ" } });
  assert.deepEqual(await decide(transfer("gap", 4)), { status: 409, body: { error: "STALE_SEQ" } });
});

test("an in-flight compilation waits within its session while another night proceeds", async () => {
  const decide = createDecider(async () => {
    await delay(45);
    return fakeAst("HOLD", "event.amount", "gte", 40);
  });
  await decide(start("slow"));
  await decide(start("fast"));
  const update = decide(event("slow", 2, "RULES_UPDATE", { rules: oneRule("hold") }));
  const next = decide(transfer("slow", 3));
  assert.equal((await decide(transfer("fast", 2))).body.decision, "APPROVE");
  assert.deepEqual((await update).body, ACK);
  assert.equal((await next).body.decision, "HOLD");
});

test("a failed compilation consumes its sequence and preserves the previous rules", async () => {
  const decide = createDecider(compileRule);
  const badStart = start("bad-start", { rules: oneRule("unsupported") });
  const failure = { status: 422, body: { error: "COMPILATION_FAILED" } };
  assert.deepEqual(await decide(badStart), failure);
  assert.deepEqual(await decide(badStart), failure);
  assert.equal((await decide(transfer("bad-start", 2))).body.decision, "APPROVE");

  const hold = "Hold it for the analysts as mule activity if the amount of this payment is 40 Taka or more. Keep checking the rest.";
  assert.deepEqual(await decide(start("bad-update", { rules: oneRule(hold) })), { status: 200, body: ACK });
  const badUpdate = event("bad-update", 2, "RULES_UPDATE", { rules: oneRule("unsupported") });
  assert.deepEqual(await decide(badUpdate), failure);
  assert.deepEqual(await decide(badUpdate), failure);
  const actual = await decide(transfer("bad-update", 3));
  assert.equal(actual.status, 200);
  assert.equal(actual.body.decision, "HOLD");
  assert.deepEqual(actual.body.reason_codes, ["MULE_ACTIVITY"]);
  assert.deepEqual(actual.body.matched_rules, ["risk"]);
  assert.equal(actual.body.balance_after, 60);
});

test("analyst release, sticky fraud knowledge, and hourly capacity", async () => {
  const decide = createDecider((text) => text === "hold"
    ? fakeAst("HOLD", "event.amount", "gte", 1)
    : fakeAst("DECLINE", "counterparty.confirmed_fraud", "eq", true, true));
  await decide(start("ledger", { rules: oneRule("hold") }));
  const held = transfer("ledger", 2);
  assert.equal((await decide(held)).body.balance_after, 60);
  const verdict = event("ledger", 3, "ANALYST_VERDICT", { ref_seq: 2, verdict: "FRAUD" });
  assert.deepEqual((await decide(verdict)).body, ACK);
  const overflow = (await decide(transfer("ledger", 4, { amount: 70 }))).body;
  assert.deepEqual(overflow.reason_codes, ["HOLD_CAPACITY_EXCEEDED"]);
  assert.equal(overflow.balance_after, 30);
  await decide(event("ledger", 5, "RULES_UPDATE", { rules: oneRule("freeze confirmed payee") }));
  const frozen = (await decide(transfer("ledger", 6, { amount: 10 }))).body;
  assert.deepEqual(frozen.actions, [{ type: "FREEZE", account_id: "A-113" }]);
  assert.deepEqual(frozen.facts, { "counterparty.confirmed_fraud": true });
  const credit = event("ledger", 7, "SALARY_CREDIT", {
    customer: practiceTransfer.customer, account_id: "A-113", amount: 50, source: "Employer",
  });
  assert.equal((await decide(credit)).body.balance_after, 80);
  assert.deepEqual((await decide(transfer("ledger", 8, { amount: 10 }))).body.reason_codes, ["ACCOUNT_FROZEN"]);
  assert.equal((await decide(held)).body.balance_after, 60);
});

test("a held internal transfer credits the receiver exactly once on LEGIT", async () => {
  const decide = createDecider(() => fakeAst("HOLD", "event.rail", "eq", "INTERNAL"));
  await decide(start("internal", { rules: oneRule("hold internal") }));
  const move = transfer("internal", 2, {
    rail: "INTERNAL", counterparty: { ...practiceTransfer.counterparty, account_id: "A-114" },
  });
  assert.equal((await decide(move)).body.balance_after, 60);
  const receiver = (seq, amount) => transfer("internal", seq, {
    account_id: "A-114", customer: { ...practiceTransfer.customer, id: "C-114" }, amount,
  });
  assert.deepEqual((await decide(receiver(3, 21))).body.reason_codes, ["INSUFFICIENT_FUNDS"]);
  await decide(event("internal", 4, "ANALYST_VERDICT", { ref_seq: 2, verdict: "LEGIT" }));
  await decide(event("internal", 5, "ANALYST_VERDICT", { ref_seq: 2, verdict: "LEGIT" }));
  assert.equal((await decide(receiver(6, 50))).body.balance_after, 10);
});

test("FRAUD verdicts flag payees even after an approved transfer", async () => {
  const decide = createDecider((text) => text === "approve"
    ? fakeAst("APPROVE", "event.amount", "gte", 1)
    : fakeAst("DECLINE", "counterparty.confirmed_fraud", "eq", true));
  await decide(start("approved-fraud", { rules: oneRule("approve") }));
  assert.equal((await decide(transfer("approved-fraud", 2, { amount: 10 }))).body.balance_after, 90);
  assert.deepEqual((await decide(event("approved-fraud", 3, "ANALYST_VERDICT", {
    ref_seq: 2, verdict: "FRAUD",
  }))).body, ACK);
  await decide(event("approved-fraud", 4, "RULES_UPDATE", { rules: oneRule("decline confirmed payee") }));
  const declined = (await decide(transfer("approved-fraud", 5, { amount: 10 }))).body;
  assert.equal(declined.decision, "DECLINE");
  assert.deepEqual(declined.facts, { "counterparty.confirmed_fraud": true });
  assert.equal(declined.balance_after, 90);
  assert.deepEqual((await decide(event("approved-fraud", 6, "ANALYST_VERDICT", {
    ref_seq: 2, verdict: "FRAUD",
  }))).body, ACK);
  assert.equal((await decide(transfer("approved-fraud", 7, { amount: 10 }))).body.balance_after, 90);
});

test("comparison operators preserve missing, strict types, substring normalization and large thresholds", () => {
  assert.equal(compare(undefined, "neq", "x"), false);
  assert.equal(compare(null, "not_in", []), false);
  assert.equal(compare(true, "eq", 1), false);
  assert.equal(compare(1, "not_in", [true, "1"]), true);
  assert.equal(compare("", "is_missing", null), false);
  assert.equal(compare("Café", "contains_any", ["CAFE\u0301"]), true);
  assert.equal(compare("Café", "contains_any", ["", 1]), false);
  assert.equal(compare(3_000_000_005, "gte", 3_000_000_000), true);
});

test("a 30-request burst settles in sequence without overdrawing", async () => {
  const decide = createDecider();
  await decide(start("burst"));
  const results = await Promise.all(Array.from({ length: 30 }, (_, index) => (
    decide(transfer("burst", 31 - index, { amount: 6 }))
  )));
  const inSequence = results.reverse().map(({ body }) => body);
  assert.deepEqual(inSequence.slice(0, 16).map((body) => body.balance_after),
    Array.from({ length: 16 }, (_, index) => 100 - 6 * (index + 1)));
  assert.ok(inSequence.slice(16).every((body) =>
    body.balance_after === 4 && body.reason_codes[0] === "INSUFFICIENT_FUNDS"));
});

test("history includes rejected attempts and exact window boundaries after a rules update", async () => {
  const decide = createDecider(() => fakeAst("HOLD", "f.out_count_10m", "eq", 1));
  await decide(start("history"));
  const rejected = transfer("history", 2, { amount: 200 });
  assert.deepEqual((await decide(rejected)).body.reason_codes, ["INSUFFICIENT_FUNDS"]);
  await decide(event("history", 3, "RULES_UPDATE", { rules: oneRule("recent outflow") }));
  const edge = "2026-12-10T23:10:02+06:00";
  const response = await decide(transfer("history", 4, { ts: edge, received_at: edge }));
  assert.equal(response.body.decision, "HOLD");
  assert.deepEqual(response.body.facts, { "f.out_count_10m": 1 });
});

test("feature windows include both edges and follow each feature's current-event rule", () => {
  const history = [
    {
      type: "TRANSFER", ts: "2026-12-10T22:29:59+06:00", account_id: "A-113", amount: 100,
      customer: { id: "C-114" }, counterparty: { account_id: "X-1", first_seen: null },
    },
    {
      type: "TRANSFER", ts: "2026-12-10T23:50:00+06:00", account_id: "A-113", amount: 20,
      customer: { id: "C-113" }, counterparty: { account_id: "X-1", first_seen: null },
    },
    {
      type: "TRANSFER", ts: "2026-12-10T23:55:00+06:00", account_id: "A-114", amount: 30,
      customer: { id: "C-114" }, counterparty: { account_id: "X-1", first_seen: null },
    },
  ];
  const current = {
    type: "TRANSFER", ts: "2026-12-11T00:00:00+06:00", account_id: "A-113", amount: 7,
    customer: { id: "C-113" }, counterparty: { account_id: "X-1", first_seen: null },
  };
  const bank = { history };

  assert.equal(readFact("f.out_count_10m", current, bank), 1);
  assert.equal(readFact("f.out_sum_30m", current, bank), 20);
  assert.equal(readFact("f.out_sum_30m_inc", current, bank), 27);
  assert.equal(readFact("f.out_new_sum_90m", current, bank), 20);
  assert.equal(readFact("f.tr_max_60m", current, bank), 20);
  assert.equal(readFact("f.payers_60m", current, bank), 2);
  assert.equal(readFact("f.senders_15m", current, bank), 2);
  assert.equal(readFact("f.out_count_10m", { ...current, account_id: undefined }, bank), undefined);
});
