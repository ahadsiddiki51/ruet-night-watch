import { eventValue, outflows } from "./protocol.js";

const TRANSFER = ["TRANSFER"];
const CARD = ["CARD_TXN"];
const CASH = ["MFS_CASHOUT"];
const LOGIN = ["LOGIN"];
const RESET = ["PASSWORD_RESET"];
const DEVICE = ["DEVICE_CHANGE"];
const OUT = [...outflows];
const ACCOUNT = "account_id";
const CUSTOMER = "customer.id";
const PAYEE = "counterparty.account_id";
const CARD_ID = "card_id";
const DEVICE_ID = "device_id";
const failed = (event) => event.success === false;
const successful = (event) => event.success === true;

const count = (events) => events.length;
const sum = (events) => events.reduce((total, event) => total + (event.amount ?? 0), 0);
const max = (events) => events.reduce((largest, event) => (
  event.amount !== undefined && (largest === undefined || event.amount > largest) ? event.amount : largest
), undefined);
const distinct = (path) => (events) => new Set(events
  .map((event) => eventValue(event, path)).filter((value) => value != null)).size;
const minutesSince = (earlier, now) => Math.floor((now - Date.parse(earlier.ts)) / 60_000);

function windowed(types, key, minutes, aggregate, { filter = () => true, includeCurrent = false } = {}) {
  return (event, { history }, now) => {
    const currentKey = eventValue(event, key);
    if (currentKey == null) return undefined;
    const cutoff = now - minutes * 60_000;
    const matches = (candidate) => types.includes(candidate.type)
      && eventValue(candidate, key) === currentKey && filter(candidate);
    const eligible = [];

    for (let index = history.length - 1; index >= 0; index--) {
      const candidate = history[index];
      const time = Date.parse(candidate.ts);
      if (time < cutoff) break;
      if (time <= now && matches(candidate)) eligible.push(candidate);
    }
    if (includeCurrent && matches(event)) eligible.push(event);
    return aggregate(eligible);
  };
}

function latest(types, key, { filter = () => true, path } = {}) {
  return (event, { history }, now) => {
    const currentKey = eventValue(event, key);
    if (currentKey == null) return undefined;
    const candidate = history.findLast((previous) => types.includes(previous.type)
      && eventValue(previous, key) === currentKey && filter(previous));
    if (!candidate) return undefined;
    return path ? eventValue(candidate, path) : minutesSince(candidate, now);
  };
}

const current = { includeCurrent: true };
const features = new Map(Object.entries({
  agents_90m: windowed(CASH, ACCOUNT, 90, distinct("agent_id"), current),
  bills_20m: windowed(["BILL_PAY"], ACCOUNT, 20, count),
  card_30m: windowed(CARD, CARD_ID, 30, count),
  card_cnt_5m: windowed(CARD, CARD_ID, 5, count),
  card_count_10m: windowed(CARD, CARD_ID, 10, count),
  card_max_120m: windowed(CARD, CARD_ID, 120, max, current),
  card_max_30m: windowed(CARD, CARD_ID, 30, max),
  card_txn_15m: windowed(CARD, CARD_ID, 15, count),
  cash_count_60m: windowed(CASH, CUSTOMER, 60, count),
  cash_max_45m: windowed(CASH, ACCOUNT, 45, max),
  cashouts_10m: windowed(CASH, ACCOUNT, 10, count),
  cp_senders_30m: windowed(TRANSFER, PAYEE, 30, distinct(ACCOUNT), current),
  cust_amt_60m: windowed([...TRANSFER, ...LOGIN], CUSTOMER, 60, sum),
  dev_big_60m: windowed([...TRANSFER, ...CASH], DEVICE_ID, 60, count, {
    filter: (event) => event.amount >= 10000,
  }),
  dev_fail_30m: windowed(LOGIN, DEVICE_ID, 30, count, { filter: failed }),
  dev_people_60m: windowed([...LOGIN, ...TRANSFER], DEVICE_ID, 60, distinct(CUSTOMER)),
  devices_60m: windowed(LOGIN, CUSTOMER, 60, distinct(DEVICE_ID)),
  failed_25m: windowed(LOGIN, CUSTOMER, 25, count, { filter: failed }),
  last_memo: latest(TRANSFER, ACCOUNT, { path: "memo" }),
  last_out_memo: latest([...TRANSFER, ...CASH], ACCOUNT, { path: "memo" }),
  last_reset_method: latest(RESET, CUSTOMER, { path: "method" }),
  mins_since_device_change: latest(DEVICE, CUSTOMER),
  mins_since_fail: latest(LOGIN, CUSTOMER, { filter: failed }),
  mins_since_login: latest(LOGIN, CUSTOMER, { filter: successful }),
  mins_since_out: latest(OUT, ACCOUNT),
  mins_since_reset: latest(RESET, CUSTOMER),
  mins_since_sim_swap: latest(["SIM_SWAP"], CUSTOMER),
  new_device: latest(DEVICE, CUSTOMER, { path: "new_device_id" }),
  out_cnt_60m: windowed(OUT, ACCOUNT, 60, count),
  out_new_sum_90m: windowed(TRANSFER, ACCOUNT, 90, sum, {
    filter: (event) => event.counterparty.first_seen == null,
  }),
  out_sum_30m_inc: windowed(OUT, ACCOUNT, 30, sum, current),
  payers_60m: windowed(TRANSFER, PAYEE, 60, distinct(ACCOUNT)),
  senders_15m: windowed(TRANSFER, PAYEE, 15, distinct(ACCOUNT), current),
  senders_to_cp_60m: windowed(TRANSFER, PAYEE, 60, distinct(ACCOUNT), current),
  small_card_10m: windowed(CARD, CARD_ID, 10, count, { filter: (event) => event.amount <= 100 }),
  tr_max_60m: windowed(TRANSFER, ACCOUNT, 60, max),
}));

for (const minutes of [20, 30, 45, 60]) {
  features.set(`failed_logins_${minutes}m`, windowed(LOGIN, CUSTOMER, minutes, count, { filter: failed }));
}
for (const minutes of [10, 15, 20, 25, 30]) {
  features.set(`out_count_${minutes}m`, windowed(OUT, ACCOUNT, minutes, count));
}
for (const minutes of [15, 30, 60, 90]) {
  features.set(`out_sum_${minutes}m`, windowed(OUT, ACCOUNT, minutes, sum));
}

const eventFields = new Set(`
  type amount account_id customer.id customer.segment customer.age_band customer.account_age_days
  customer.last_active_days customer.avg_monthly_out customer.home_geo geo device_id rail memo
  counterparty.account_id counterparty.bank counterparty.name counterparty.first_seen agent_id card_id
  merchant.id merchant.category merchant.country entry_mode biller_category source source_country
  success old_device_id new_device_id method beneficiary.account_id beneficiary.bank beneficiary.name
  ref_seq verdict
`.trim().split(/\s+/));

function transferOnly(read) {
  return (event, bank, now) => event.type === "TRANSFER" ? read(event, bank, now) : undefined;
}

const builtins = new Map(Object.entries({
  "account.balance": (event, bank) => bank.balances.get(event.account_id),
  "txn.hour": (event) => Number(event.ts.slice(11, 13)),
  "txn.geo_is_home": (event) => event.geo === undefined ? undefined : event.geo === event.customer.home_geo,
  "txn.amount_pct_of_monthly_avg": (event) => Number(
    BigInt(event.amount) * 100n / BigInt(Math.max(1, event.customer.avg_monthly_out))
  ),
  "counterparty.is_new": transferOnly((event) => event.counterparty.first_seen === null),
  "counterparty.first_seen_days": transferOnly((event) => {
    const firstSeen = event.counterparty.first_seen;
    if (firstSeen === null) return undefined;
    return (Date.parse(event.ts.slice(0, 10)) - Date.parse(firstSeen)) / 86_400_000;
  }),
  "counterparty.confirmed_fraud": transferOnly((event, bank) => bank.fraudPayees.has(event.counterparty.account_id)),
  "counterparty.mins_since_beneficiary_add": transferOnly((event, bank, now) => {
    const previous = bank.history.findLast((candidate) => candidate.type === "BENEFICIARY_ADD"
      && candidate.customer.id === event.customer.id
      && candidate.beneficiary.account_id === event.counterparty.account_id);
    return previous ? minutesSince(previous, now) : undefined;
  }),
}));

export function readFact(keyword, event, bank) {
  if (keyword.startsWith("event.")) {
    const path = keyword.slice(6);
    return eventFields.has(path) ? eventValue(event, path) : undefined;
  }
  const getter = keyword.startsWith("f.") ? features.get(keyword.slice(2))
    : outflows.has(event.type) ? builtins.get(keyword) : undefined;
  return getter?.(event, bank, Date.parse(event.ts));
}
