export const inflows = new Set(["SALARY_CREDIT", "REMITTANCE_IN"]);
export const outflows = new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);
export const isMoney = (type) => inflows.has(type) || outflows.has(type);

export const error = (status, code) => ({ status, body: { error: code } });
export const ok = (body) => ({ status: 200, body });
export const ack = () => ok({
  decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [],
});

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value) => typeof value === "string";
const integer = Number.isSafeInteger;
const positive = (value) => integer(value) && value > 0;
const nonnegative = (value) => integer(value) && value >= 0;
const boolean = (value) => typeof value === "boolean";
const oneOf = (...values) => (value) => values.includes(value);

function date(value) {
  if (!string(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function timestamp(value) {
  return string(value) && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\+06:00$/.test(value)
    && date(value.slice(0, 10));
}

const envelope = { session_id: string, seq: positive, type: string, ts: timestamp, received_at: timestamp };
const customer = {
  id: string,
  segment: oneOf("STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"),
  age_band: oneOf("18-25", "26-35", "36-45", "46-59", "60+"),
  account_age_days: nonnegative, last_active_days: nonnegative,
  avg_monthly_out: nonnegative, home_geo: string,
};
const money = { customer, account_id: string, amount: positive };
const beneficiary = { account_id: string, bank: string, name: string };
const counterparty = { ...beneficiary, first_seen: { check: date, nullable: true } };
const memo = { check: string, nullable: true, optional: true };
const account = { account_id: string, customer_id: string, balance: nonnegative };
const config = {
  night_start: timestamp, night_end: timestamp,
  hold_capacity_per_hour: nonnegative, gap_timeout_ms: nonnegative,
  accounts: { items: account }, rules: object,
};
const schemas = new Map(Object.entries({
  SESSION_START: { config },
  SESSION_END: {},
  RULES_UPDATE: { rules: object },
  LOGIN: { customer, device_id: string, geo: string, success: boolean },
  SIM_SWAP: { customer },
  DEVICE_CHANGE: { customer, old_device_id: string, new_device_id: string },
  PASSWORD_RESET: { customer, device_id: string, method: string },
  BENEFICIARY_ADD: { customer, beneficiary },
  TRANSFER: { ...money, rail: oneOf("NPSB", "BEFTN", "RTGS", "INTERNAL"), device_id: string, geo: string, counterparty, memo },
  MFS_CASHOUT: { ...money, agent_id: string, geo: string, memo },
  CARD_TXN: { ...money, card_id: string, merchant: { id: string, category: string, country: string }, entry_mode: oneOf("ONLINE", "POS") },
  BILL_PAY: { ...money, biller_category: string },
  SALARY_CREDIT: { ...money, source: string },
  REMITTANCE_IN: { ...money, source_country: string },
  ANALYST_VERDICT: { ref_seq: positive, verdict: oneOf("FRAUD", "LEGIT") },
}));

function checkFields(value, schema) {
  if (!object(value)) return "INVALID_FIELD";
  for (const [key, spec] of Object.entries(schema)) {
    const field = Object.hasOwn(value, key) ? value[key] : undefined;
    if (field === undefined || field === null) {
      if ((field === undefined && spec.optional) || (field === null && spec.nullable)) continue;
      return "MISSING_FIELD";
    }
    if (typeof spec === "function" || spec.check) {
      const check = spec.check ?? spec;
      if (!check(field)) return "INVALID_FIELD";
    } else if (spec.items) {
      if (!Array.isArray(field)) return "INVALID_FIELD";
      for (const item of field) {
        const problem = checkFields(item, spec.items);
        if (problem) return problem;
      }
    } else {
      const problem = checkFields(field, spec);
      if (problem) return problem;
    }
  }
}

export function validate(event) {
  if (!object(event)) return "MALFORMED_JSON";
  const envelopeProblem = checkFields(event, envelope);
  if (envelopeProblem) return envelopeProblem;
  const schema = schemas.get(event.type);
  if (!schema) return "UNKNOWN_TYPE";
  const problem = checkFields(event, schema);
  if (problem) return problem;
  if (event.received_at < event.ts || (event.seq === 1) !== (event.type === "SESSION_START")) {
    return "INVALID_FIELD";
  }
  if (event.type === "SESSION_START") {
    const { night_start, night_end, accounts } = event.config;
    if (night_end < night_start || new Set(accounts.map((entry) => entry.account_id)).size !== accounts.length) {
      return "INVALID_FIELD";
    }
  }
}

export function eventValue(event, path) {
  let value = event;
  for (const part of path.split(".")) {
    if (!object(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

function documentedFields(value, shape) {
  const fields = {};
  for (const [key, spec] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) continue;
    const field = value[key];
    fields[key] = typeof spec === "function" || spec.check || spec.items
      ? field : documentedFields(field, spec);
  }
  return fields;
}

export function normalizeEvent(event) {
  return documentedFields(event, { ...envelope, ...schemas.get(event.type) });
}
