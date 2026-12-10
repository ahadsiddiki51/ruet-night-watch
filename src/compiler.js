import { resolveFact } from "./rule-vocabulary.js";

const reasons = new Map([
  ["account takeover", "ACCOUNT_TAKEOVER"],
  ["mule activity", "MULE_ACTIVITY"],
  ["social engineering scam", "SOCIAL_ENGINEERING_SCAM"],
  ["card testing", "CARD_TESTING"],
  ["dormant reactivation", "DORMANT_REACTIVATION"],
  ["no fraud reason", "NONE"],
]);

const leaf = (fact, op, value) => ({ fact, op, value });
const numeric = /^(?:(at least|no more than|more than|less than|equal to|not equal to|something other than)\s+)?(?:the number\s+)?(-?\d+)(?:\s*(?:taka|times|days|minutes|percent|%))?(?:\s+(or more|or less))?$/;
const boundaries = {
  "at least": "gte", "no more than": "lte", "more than": "gt", "less than": "lt",
  "equal to": "eq", "not equal to": "neq", "something other than": "neq",
  "or more": "gte", "or less": "lte",
};

function numberLeaf(fact, phrase) {
  const match = numeric.exec(phrase);
  if (!match || (match[1] && match[3])) throw new Error("Unrecognized numeric comparison");
  return leaf(fact, boundaries[match[1] ?? match[3]] ?? "eq", Number(match[2]));
}

const enums = new Map(Object.entries({
  "event.type": { login: "LOGIN", "device change": "DEVICE_CHANGE", "sim swap": "SIM_SWAP", "password reset": "PASSWORD_RESET",
    "beneficiary add": "BENEFICIARY_ADD", transfer: "TRANSFER", "mfs cash-out": "MFS_CASHOUT", "cash-out": "MFS_CASHOUT",
    "card payment": "CARD_TXN", "card transaction": "CARD_TXN", "bill payment": "BILL_PAY", "salary credit": "SALARY_CREDIT",
    "incoming remittance": "REMITTANCE_IN", "analyst verdict": "ANALYST_VERDICT" },
  "event.rail": { npsb: "NPSB", beftn: "BEFTN", rtgs: "RTGS", internal: "INTERNAL", "internal transfer": "INTERNAL", "within this bank": "INTERNAL" },
  "event.customer.segment": { student: "STUDENT", students: "STUDENT", salaried: "SALARIED", business: "BUSINESS", elderly: "ELDERLY",
    "expat family": "EXPAT_FAMILY", "expatriate family": "EXPAT_FAMILY", general: "GENERAL" },
  "event.customer.age_band": { "18-25": "18-25", "18 to 25": "18-25", "26-35": "26-35", "26 to 35": "26-35",
    "36-45": "36-45", "36 to 45": "36-45", "46-59": "46-59", "46 to 59": "46-59", "60+": "60+", "60 or more": "60+" },
  "event.entry_mode": { online: "ONLINE", pos: "POS", "point of sale": "POS" },
  "event.verdict": { fraud: "FRAUD", legit: "LEGIT", legitimate: "LEGIT" },
}));

function scalar(text, fact, quoted) {
  const phrase = text.trim().replace(/^the (?:number|string|boolean) /, "");
  const string = /^@(\d+)@$/.exec(phrase);
  if (string && Object.hasOwn(quoted, string[1])) return quoted[Number(string[1])];
  if (phrase === "true") return true;
  if (phrase === "false") return false;
  if (phrase === "null") return null;
  const value = enums.get(fact)?.[phrase.replace(/^(?:a |an |aged |at the )/, "").replace(/ customers?$/, "")];
  if (typeof value === "string") return value;
  if (/^-?\d+$/.test(phrase)) return Number(phrase);
  throw new Error("Unrecognized rule value");
}

function list(text, fact, quoted) {
  const phrase = text.replace(/^(?:(?:these|the following)(?: values| words| strings)?|the values)\s*:\s*|^:\s*/, "")
    .replace(/^\[|\]$/g, "");
  if (/^(?:(?:an? |the )?empty (?:list|set)|no (?:values|words|strings))\b/.test(phrase)) return [];
  return phrase.split(/\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+(?!more\b)/)
    .map((item) => scalar(item, fact, quoted));
}

function comparison(fact, operator, value, quoted) {
  if (operator === "is" && value === "missing or null") return leaf(fact, "is_missing", null);
  if (operator === "contains any of these, ignoring case:") return leaf(fact, "contains_any", list(value, fact, quoted));
  if (operator === "is one of" || operator === "is none of") {
    return leaf(fact, operator === "is one of" ? "in" : "not_in", list(value, fact, quoted));
  }
  const op = { "is not equal to": "neq", "is something other than": "neq", "is equal to": "eq", "equals": "eq", is: "eq" }[operator];
  try {
    return leaf(fact, op, scalar(value, fact, quoted));
  } catch {
    const result = numberLeaf(fact, value);
    if (op === "neq" && result.op === "eq") result.op = "neq";
    return result;
  }
}

function describedComparison(text, quoted) {
  const operators = /\s+(contains any of these, ignoring case:|is one of|is none of|is not equal to|is something other than|is equal to|equals|is)(?=\s|:|$)\s*/g;
  let unknown;
  for (const match of text.matchAll(operators)) {
    const description = text.slice(0, match.index);
    const value = text.slice(match.index + match[0].length);
    if (!description || !value || /^@\d+@|\b(?:and|or) it is not the case that\b/.test(description)) continue;
    const fact = resolveFact(description);
    try {
      const result = comparison(fact, match[1], value, quoted);
      if (fact !== "unknown") return result;
      unknown = result;
    } catch {
      // An operator word can also appear inside the description of a fact.
    }
  }
  if (unknown) return unknown;
  throw new Error("Unrecognized comparison");
}

function atom(text, quoted) {
  let match = /^(.+?) (?:was|happened|occurred|took place) ((?:(?:at least|no more than|more than|less than) )?-?\d+) minutes? ago( or more| or less)?$/.exec(text);
  if (match) return numberLeaf(resolveFact(`minutes since ${match[1]}`), match[2] + (match[3] ?? ""));
  match = /^((?:the customer's |their )?sim(?: card)?) was (swapped|replaced) ((?:(?:at least|no more than|more than|less than) )?-?\d+) minutes? ago( or more| or less)?$/.exec(text);
  if (match) return numberLeaf("f.mins_since_sim_swap", match[3] + (match[4] ?? ""));

  if (/^(?:it's |it is |this is )?a transfer to a payee (?:they have|the customer has|this customer has) never paid before$/.test(text)
    || /^the payee is new$/.test(text)) return leaf("counterparty.is_new", "eq", true);

  match = /^(?:the )?(?:customer|customer's account) has failed to log in (.+?) in the (\d+) minutes before (?:this event|this one)$/.exec(text);
  if (match) {
    const fact = match[2] === "25" ? "f.failed_25m" : "f.failed_logins_" + match[2] + "m";
    return numberLeaf(fact, match[1].replace("times ", "").replace(/ times$/, ""));
  }

  match = /^(?:the|this) account (?:has already sent|already made|has already made) (.+?) outgoing payments? in the (\d+) minutes before (?:this event|this one)$/.exec(text);
  if (match) {
    const fact = match[2] === "60" ? "f.out_cnt_60m" : "f.out_count_" + match[2] + "m";
    return numberLeaf(fact, match[1]);
  }

  match = /^(?:it's|it is|this is|the event is|the payment is) (.+)$/.exec(text);
  if (match && Object.hasOwn(enums.get("event.type"), match[1].replace(/^(?:a |an )/, ""))) {
    return leaf("event.type", "eq", scalar(match[1], "event.type", quoted));
  }
  match = /^(?:(?:the )?transfer (?:was |is )?)?(?:sent |goes )?(?:by|via|over) (npsb|beftn|rtgs|internal)$/.exec(text);
  if (match) return leaf("event.rail", "eq", scalar(match[1], "event.rail", quoted));
  match = /^(?:(?:the |this )?customer is |(?:an? )?)(student|elderly|salaried|business|expat family|general)(?: customers?)?$/.exec(text);
  if (match) return leaf("event.customer.segment", "eq", scalar(match[1], "event.customer.segment", quoted));
  match = /^(?:(?:the |this )?customer is )?aged (.+)$/.exec(text);
  if (match) return leaf("event.customer.age_band", "eq", scalar(match[1], "event.customer.age_band", quoted));
  return describedComparison(text, quoted);
}

function condition(text, quoted, cache = new Map()) {
  const cleaned = text.trim().replace(/[,.!]+$/, "");
  if (cache.has(cleaned)) return cache.get(cleaned);
  const result = parseCondition(cleaned, quoted, cache);
  cache.set(cleaned, result);
  return result;
}

function parseCondition(text, quoted, cache) {
  const parse = (phrase) => condition(phrase, quoted, cache);
  if (/^all of (?:an?|the) empty (?:list|set) of conditions\b/.test(text)) return { all: [] };
  if (/^(?:any|one|any one) of (?:an?|the) empty (?:list|set) of conditions\b/.test(text)) return { any: [] };
  const negation = "it is not the case that ";
  if (text.startsWith(negation)) {
    const child = parse(text.slice(negation.length));
    return child ? { not: child } : undefined;
  }

  const any = /^(?:either\s+|any(?: one)? of (?:these|the following)(?: conditions)?:\s*)/.exec(text);
  const all = /^(?:both\s+|all of (?:these|the following)(?: conditions)?:\s*|(?:\d+|two|three|four|five) (?:conditions|things)(?: (?:come together|are true|are met))?:\s*)/.exec(text);
  const marker = any ?? all;
  const expression = marker ? text.slice(marker[0].length) : text;
  let single;
  if (!marker) {
    try {
      single = atom(expression, quoted);
    } catch {
      // The condition may have multiple children.
    }
  }

  const kind = any ? "any" : "all";
  const dividers = any ? /,\s*(?:or\s+)?|;\s*|\s+or\s+/g : /,\s*(?:and\s+)?|;\s*|\s+and\s+/g;
  for (const separator of expression.matchAll(dividers)) {
    const rightText = expression.slice(separator.index + separator[0].length).replace(/^on top of (?:both|all) of those\s+/, "");
    if (/^@\d+@/.test(rightText) || any && /^(?:more|less|null)\b/.test(rightText)) continue;
    const left = parse(expression.slice(0, separator.index));
    if (!left) continue;
    const right = parse(rightText) ?? (any ? parse(`any one of these: ${rightText}`) : undefined);
    if (single?.fact !== "unknown" && single && (left.fact === "unknown" || right?.fact === "unknown")) continue;
    if (left && right) return { [kind]: right[kind] && !/^(?:all |both |either |any )/.test(rightText) ? [left, ...right[kind]] : [left, right] };
  }
  return single;
}

/** Convert supported spoken patterns to the documented rule AST. */
export function compileRule(text) {
  const quoted = [];
  const clean = text.replace(/"((?:\\["\\]|[^"\\]|\\(?!["\\]))*)"|“([^”]*)”/g, (_, straight, curly) => {
    const value = straight === undefined ? curly : straight.replace(/\\(["\\])/g, "$1");
    quoted.push(value);
    return "@" + (quoted.length - 1) + "@";
  }).replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, " ").trim()
    .replace(/\s*\((?:a )?transfers?, mfs cash-outs?, card payments?(?:,)? (?:or|and) bill payments?\)/g, "");

  const outcome = /\b(approve|hold|decline) it(?: for the analysts)? (?:as (?:an? )?|with )(account takeover|mule activity|social engineering scam|card testing|dormant reactivation|no fraud reason)(,? and freeze the account|, freeze the account)?\b/.exec(clean);
  const stop = /(?:[,;]?\s+and |[.!;]\s*(?:once (?:that|it) matches,\s*)?)(don't check any further rules|keep checking the rest)[.!]?$/.exec(clean);
  if (!outcome || !stop) throw new Error("Unrecognized outcome");
  const start = clean.slice(0, outcome.index).trim();
  const end = clean.slice(outcome.index + outcome[0].length, stop.index).trim();
  let spoken;
  if (/^(?:if|when) /.test(start) && !end) spoken = start.replace(/^(?:if|when) /, "").replace(/(?:[,.;]\s*)?\s+then$/, "");
  else if (!start && /^(?:[,.;]\s*)?(?:when|if) /.test(end)) spoken = end.replace(/^(?:[,.;]\s*)?(?:when|if) /, "");
  else throw new Error("Unrecognized condition placement");
  const when = condition(spoken, quoted);
  if (!when) throw new Error("Unrecognized condition");
  return {
    when,
    then: {
      decision: outcome[1].toUpperCase(), reason: reasons.get(outcome[2]), freeze: Boolean(outcome[3]),
    },
    stop: stop[1].startsWith("don't"),
  };
}
