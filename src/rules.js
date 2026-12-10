import { addAbortListener } from "node:events";
import { readFact } from "./facts.js";

const severity = { APPROVE: 0, HOLD: 1, DECLINE: 2 };
const normalize = (value) => value.normalize("NFC").toLowerCase();

export function compare(fact, op, value) {
  if (op === "is_missing") return fact == null;
  if (fact == null || !["string", "boolean", "number"].includes(typeof fact)) return false;
  switch (op) {
    case "eq": return fact === value;
    case "neq": return typeof fact === typeof value && fact !== value;
    case "gt": return typeof fact === "number" && Number.isInteger(value) && fact > value;
    case "gte": return typeof fact === "number" && Number.isInteger(value) && fact >= value;
    case "lt": return typeof fact === "number" && Number.isInteger(value) && fact < value;
    case "lte": return typeof fact === "number" && Number.isInteger(value) && fact <= value;
    case "in": return Array.isArray(value) && value.includes(fact);
    case "not_in": return Array.isArray(value) && !value.includes(fact);
    case "contains_any": {
      if (typeof fact !== "string" || !Array.isArray(value) || !value.every((word) => typeof word === "string")) return false;
      const haystack = normalize(fact);
      return value.some((word) => haystack.includes(normalize(word)));
    }
    default: return false;
  }
}

function evaluate(condition, facts) {
  if (condition.all) return condition.all.every((child) => evaluate(child, facts));
  if (condition.any) return condition.any.some((child) => evaluate(child, facts));
  if (condition.not) return !evaluate(condition.not, facts);
  return compare(facts.get(condition.fact), condition.op, condition.value);
}

function collectFacts(condition, keys) {
  if (condition.all || condition.any) {
    for (const child of condition.all ?? condition.any) collectFacts(child, keys);
  } else if (condition.not) collectFacts(condition.not, keys);
  else keys.add(condition.fact);
}

function compareIds(left, right) {
  const a = Array.from(left);
  const b = Array.from(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = a[index].codePointAt(0) - b[index].codePointAt(0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

export async function compileRuleset(ruleset, compiler) {
  const enabled = ruleset.rules.filter(({ enabled }) => enabled)
    .sort((a, b) => (a.priority - b.priority) || compareIds(a.id, b.id));
  const controller = new AbortController();
  // The request may already have spent 1.5 seconds waiting for an earlier sequence.
  const timer = setTimeout(() => controller.abort(new Error("Compilation deadline exceeded")), 5000);
  let listener;
  try {
    const deadline = new Promise((_, reject) => {
      listener = addAbortListener(controller.signal, () => reject(controller.signal.reason));
    });
    const translated = Promise.all(enabled.map(async ({ id, text }) => ({
      ...await compiler(text, { signal: controller.signal }), id,
    })));
    const rules = await Promise.race([translated, deadline]);
    const keys = new Set();
    for (const rule of rules) collectFacts(rule.when, keys);
    return { default: ruleset.default, rules, keys };
  } finally {
    clearTimeout(timer);
    listener?.[Symbol.dispose]();
    controller.abort();
  }
}

export function runRules(ruleset, event, bank) {
  const values = new Map();
  for (const key of ruleset.keys) values.set(key, readFact(key, event, bank));
  const facts = Object.fromEntries([...values]
    .filter(([key]) => !key.startsWith("event."))
    .map(([key, value]) => [key, value ?? null]));

  const matched_rules = [];
  const reasons = new Set();
  let decision = "APPROVE";
  let freeze = false;
  for (const rule of ruleset.rules) {
    if (!evaluate(rule.when, values)) continue;
    matched_rules.push(rule.id);
    if (rule.then.reason !== "NONE") reasons.add(rule.then.reason);
    if (severity[rule.then.decision] > severity[decision]) decision = rule.then.decision;
    if (rule.then.decision === "DECLINE" && rule.then.freeze) freeze = true;
    if (rule.stop) break;
  }

  if (matched_rules.length === 0) {
    decision = ruleset.default.decision;
    reasons.add(ruleset.default.reason);
  }
  return {
    decision, reason_codes: reasons.size ? [...reasons] : ["NONE"], matched_rules, facts, freeze,
  };
}
