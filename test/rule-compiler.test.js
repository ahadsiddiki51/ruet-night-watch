import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRule } from "../src/compiler.js";
import { compileRuleset, runRules } from "../src/rules.js";

const fieldDescriptions = {
  "event.type": "the kind of transaction",
  "event.amount": "the amount of this payment",
  "event.account_id": "the customer's own account number",
  "event.customer.id": "the customer's identifier",
  "event.customer.segment": "the segment this customer belongs to",
  "event.customer.age_band": "the customer's age group",
  "event.customer.account_age_days": "days since this account was opened",
  "event.customer.last_active_days": "days since the customer was last active before tonight",
  "event.customer.avg_monthly_out": "the customer's average monthly outgoing amount",
  "event.customer.home_geo": "the customer's usual city",
  "event.geo": "the district where the payment was made",
  "event.device_id": "the device used for this transfer",
  "event.rail": "the rail used for the transfer",
  "event.memo": "the note the customer left on the payment",
  "event.counterparty.account_id": "the recipient's account number",
  "event.counterparty.bank": "the bank of this payee",
  "event.counterparty.name": "the name of the recipient",
  "event.counterparty.first_seen": "the date on which the customer first paid the recipient",
  "event.agent_id": "the identifier of the cash-out agent",
  "event.card_id": "the identifier of the card used",
  "event.merchant.id": "the merchant identifier",
  "event.merchant.category": "what the merchant sells",
  "event.merchant.country": "the country of this merchant",
  "event.entry_mode": "how the card was used",
  "event.biller_category": "the kind of bill that was paid",
  "event.source": "who paid the salary",
  "event.source_country": "the country the remittance came from",
  "event.success": "whether the login attempt succeeded",
  "event.old_device_id": "the device before the change",
  "event.new_device_id": "the device after the change",
  "event.method": "the method used to reset the customer's password",
  "event.beneficiary.account_id": "the saved beneficiary's account number",
  "event.beneficiary.bank": "the saved beneficiary's bank",
  "event.beneficiary.name": "the name of the saved beneficiary",
  "event.ref_seq": "the sequence number referred to by the verdict",
  "event.verdict": "the analyst's verdict",
  "account.balance": "how much the customer could still spend from the account",
  "txn.hour": "the hour shown on the clock in Dhaka",
  "txn.geo_is_home": "whether the payment location matches the customer's home district",
  "txn.amount_pct_of_monthly_avg": "the amount expressed as a percentage of the average monthly outflow",
  "counterparty.is_new": "whether this is a transfer to a payee the customer has never paid before",
  "counterparty.first_seen_days": "how many days ago the customer first paid this payee",
  "counterparty.confirmed_fraud": "whether an analyst has confirmed fraud for this recipient",
  "counterparty.mins_since_beneficiary_add": "whole minutes elapsed since saving this payee as a beneficiary",
};

test("each event and built-in keyword compiles from an independently written description", () => {
  const mismatches = [];
  for (const [fact, description] of Object.entries(fieldDescriptions)) {
    const rule = compileRule(`If ${description} is missing or null, then approve it with no fraud reason and keep checking the rest.`);
    if (rule.when.fact !== fact || rule.when.op !== "is_missing") mismatches.push({ description, fact, actual: rule.when });
  }
  assert.deepEqual(mismatches, []);
});

const outgoing = "transfers, MFS cash-outs, card payments, or bill payments";
const featureDescriptions = {
  agents_90m: "the count of different cash-out agents used by this account in the last 90 minutes, counting this cash-out too",
  bills_20m: "the count of bill payments earlier on the same account in the 20 minutes before this event",
  card_30m: "the count of earlier card charges on this card during the last 30 minutes",
  card_cnt_5m: "how many earlier payments were made with the same card in the last 5 minutes",
  card_count_10m: "the count of previous card transactions on the same card in the last 10 minutes",
  card_max_120m: "the greatest card payment amount for this card over the last 120 minutes including the current charge",
  card_max_30m: "the highest amount on an earlier card charge for this card in the last 30 minutes",
  card_txn_15m: "the count of previous card payments on this card over the last 15 minutes",
  cash_count_60m: "the number of previous cash withdrawals by this customer in the past 60 minutes",
  cash_max_45m: "the largest cash withdrawal from this account in the last 45 minutes before this one",
  cashouts_10m: "the number of prior cash-outs from this account in the last 10 minutes",
  cp_senders_30m: "the number of distinct sender accounts making transfers to the same recipient over the past 30 minutes, including the current transfer",
  cust_amt_60m: "the total value of previous transfers or sign-ins from the same customer over the last 60 minutes",
  dev_big_60m: "the count of transfers or mobile cash-outs on this device in the last 60 minutes whose amount is 10000 or more",
  dev_fail_30m: "how many failed sign-ins took place on this device in the prior 30 minutes",
  dev_people_60m: "the number of unique customers who logged in or sent transfers on the same device in the prior 60 minutes",
  devices_60m: "the count of distinct devices from which this customer logged in over the last 60 minutes",
  failed_25m: "the count of the customer's unsuccessful logins over the previous 25 minutes",
  last_memo: "the note from the account's most recent earlier transfer",
  last_out_memo: "the memo of the previous transfer or cash withdrawal from this account",
  last_reset_method: "the method of this customer's most recent password reset",
  mins_since_device_change: "the elapsed minutes since the customer's most recent device change",
  mins_since_fail: "the minutes that have passed since the customer's most recent unsuccessful login",
  mins_since_login: "the minutes since this customer's last successful sign-in",
  mins_since_out: `the minutes since the last of these outgoing payments from the same account: ${outgoing}`,
  mins_since_reset: "the number of minutes since this customer last reset their password",
  mins_since_sim_swap: "minutes elapsed since the customer last had their SIM card replaced",
  new_device: "the device the customer switched to in their most recent device change",
  out_cnt_60m: `the count of earlier outgoing payments (${outgoing}) on this account during the past 60 minutes`,
  out_new_sum_90m: "the total Taka from earlier transfers to first-time payees from the same account in the last 90 minutes",
  out_sum_30m_inc: `the combined value of ${outgoing} from this account in the last 30 minutes including this event`,
  payers_60m: "the count of distinct sender accounts that transferred to this payee in the previous 60 minutes",
  senders_15m: "the count of unique accounts transferring to the same payee in the past 15 minutes, plus this transfer",
  senders_to_cp_60m: "the count of different sending accounts reaching the same payee in the past 60 minutes, counting this transfer too",
  small_card_10m: "the number of prior card payments no more than 100 Taka on the same card in the past 10 minutes",
  tr_max_60m: "the maximum prior transfer amount from this account in the last 60 minutes",
};

for (const minutes of [20, 30, 45, 60]) {
  featureDescriptions[`failed_logins_${minutes}m`] = `the number of logins that failed for this customer in the previous ${minutes} minutes`;
}
for (const minutes of [10, 15, 20, 25, 30]) {
  featureDescriptions[`out_count_${minutes}m`] = `the number of past outgoing payments (${outgoing}) from the same account over the last ${minutes} minutes`;
}
for (const minutes of [15, 30, 60, 90]) {
  featureDescriptions[`out_sum_${minutes}m`] = `the total amount of prior outgoing payments (${outgoing}) from this account over the last ${minutes} minutes`;
}

test("each historical feature compiles from an independently written description", () => {
  const mismatches = [];
  for (const [name, description] of Object.entries(featureDescriptions)) {
    const rule = compileRule(`Hold it for the analysts as mule activity when ${description} is missing or null. Keep checking the rest.`);
    const fact = `f.${name}`;
    if (rule.when.fact !== fact || rule.when.op !== "is_missing") mismatches.push({ description, fact, actual: rule.when });
  }
  assert.deepEqual(mismatches, []);
});

test("unsupported filters remain missing instead of reading an unfiltered feature", () => {
  const descriptions = [
    "the number of card charges of at least 500 Taka on the same card in the last 10 minutes",
    "the count of earlier transfers or cash-outs from the same device with amounts of 12000 Taka or more in the previous 60 minutes",
    "the number of distinct merchants used for card charges on the same card in the last 10 minutes",
  ];
  for (const description of descriptions) {
    const { when } = compileRule(`If ${description} is missing or null, approve it with no fraud reason and keep checking the rest.`);
    assert.deepEqual(when, { fact: "unknown", op: "is_missing", value: null }, description);
  }
});

const rule = (id, priority, text, enabled = true) => ({ id, priority, text, enabled });
const ledger = { balances: new Map([["A", 80000]]), history: [] };
const event = { type: "CARD_TXN", account_id: "A", card_id: "C", amount: 15000, ts: "2026-12-10T23:10:00+06:00" };

test("rule engine sorts ties by code point, merges reasons, and stops at a matching rule", async () => {
  const source = {
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [
      rule("later", 3, "If the number of previous card payments on this card in the last 5 minutes is 0, decline it as card testing and keep checking the rest."),
      rule("\u{10000}", 1, "If the account balance is at least 20000, hold it as mule activity and keep checking the rest."),
      rule("\uE000", 1, "When the amount is at least 10000, then hold it as mule activity and keep checking the rest."),
      rule("stop", 2, "Decline it as a dormant reactivation and freeze the account if the amount is more than 10000. Don't check any further rules."),
      rule("non-match", 0, "If the Dhaka hour is 12, decline it as an account takeover and don't check any further rules."),
      rule("disabled", -1, "This should never be compiled", false),
    ],
  };
  const result = runRules(await compileRuleset(source, compileRule), event, ledger);
  assert.deepEqual(result, {
    decision: "DECLINE",
    reason_codes: ["MULE_ACTIVITY", "DORMANT_REACTIVATION"],
    matched_rules: ["\uE000", "\u{10000}", "stop"],
    facts: { "txn.hour": 23, "account.balance": 80000, "f.card_cnt_5m": 0 },
    freeze: true,
  });
});

test("later weaker decisions preserve the stronger match and an unmatched event uses the default", async () => {
  const source = {
    default: { decision: "HOLD", reason: "CARD_TESTING" },
    rules: [
      rule("decline", 1, 'If it is not the case that the merchant country is none of these: "BD", decline it as an account takeover and freeze the account and keep checking the rest.'),
      rule("approve", 2, 'If the merchant country is equal to "BD", approve it with no fraud reason and keep checking the rest.'),
    ],
  };
  const ruleset = await compileRuleset(source, compileRule);
  const match = runRules(ruleset, { ...event, merchant: { country: "BD" } }, ledger);
  assert.deepEqual(match, {
    decision: "DECLINE", reason_codes: ["ACCOUNT_TAKEOVER"], matched_rules: ["decline", "approve"], facts: {}, freeze: true,
  });
  const fallback = runRules(ruleset, { ...event, merchant: { country: "Bd" } }, ledger);
  assert.deepEqual(fallback, {
    decision: "HOLD", reason_codes: ["CARD_TESTING"], matched_rules: [], facts: {}, freeze: false,
  });
  assert.equal(runRules(ruleset, event, ledger).decision, "DECLINE");
});
