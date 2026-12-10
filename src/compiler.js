const reasons = new Map([
  ["account takeover", "ACCOUNT_TAKEOVER"],
  ["mule activity", "MULE_ACTIVITY"],
  ["social engineering scam", "SOCIAL_ENGINEERING_SCAM"],
  ["card testing", "CARD_TESTING"],
  ["dormant reactivation", "DORMANT_REACTIVATION"],
  ["no fraud reason", "NONE"],
]);

const leaf = (fact, op, value) => ({ fact, op, value });
const numeric = /^(?:(at least|no more than|more than|less than|equal to|not equal to|something other than)\s+)?(?:the number\s+)?(-?\d+)(?:\s+(?:taka|times|days|minutes|percent))?(?:\s+(or more|or less))?$/;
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

function atom(text, quoted) {
  let match = /^(?:the customer's (?:latest )?sim (?:swap was|was swapped)|their sim was swapped) (at least |no more than |more than |less than )?(-?\d+) minutes ago( or more| or less)?$/.exec(text);
  if (match) return numberLeaf("f.mins_since_sim_swap", (match[1] ?? "") + match[2] + (match[3] ?? ""));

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

  match = /^(?:the |this )?(amount|available balance|account balance|dhaka hour) is (.+)$/.exec(text);
  if (match) {
    const fact = { amount: "event.amount", "available balance": "account.balance",
      "account balance": "account.balance", "dhaka hour": "txn.hour" }[match[1]];
    if (match[2] === "missing or null") return leaf(fact, "is_missing", null);
    return numberLeaf(fact, match[2]);
  }

  match = /^(?:the )?(?:customer's )?memo contains any of these, ignoring case:\s*(.+)$/.exec(text);
  if (match && /^(?:@[\d]+@(?:, | and |, and )?)+$/.test(match[1])) {
    const values = [...match[1].matchAll(/@(\d+)@/g)].map((item) => quoted[Number(item[1])]);
    return leaf("event.memo", "contains_any", values);
  }

  match = /^(?:it's|it is|this is) (?:a )?(transfer|mfs cash-out|card payment|bill payment)$/.exec(text);
  if (match) {
    const types = { transfer: "TRANSFER", "mfs cash-out": "MFS_CASHOUT",
      "card payment": "CARD_TXN", "bill payment": "BILL_PAY" };
    return leaf("event.type", "eq", types[match[1]]);
  }
  throw new Error("Unrecognized condition");
}

function condition(text, quoted) {
  const cleaned = text.trim().replace(/[,.]+$/, "");
  // Try a complete leaf first so boundaries and missing tests keep their own "or".
  try {
    return atom(cleaned, quoted);
  } catch (cause) {
    if (cleaned.startsWith("it is not the case that ")) {
      return { not: condition(cleaned.slice("it is not the case that ".length), quoted) };
    }
    if (cleaned.startsWith("either ")) {
      const expression = cleaned.slice(7);
      for (const separator of expression.matchAll(/\s+or\s+/g)) {
        try {
          return { any: [condition(expression.slice(0, separator.index), quoted),
            condition(expression.slice(separator.index + separator[0].length), quoted)] };
        } catch {
          // An "or" inside a numeric boundary does not split the group.
        }
      }
      throw cause;
    }
    const expression = cleaned.replace(/^(?:both |all of these:\s*|three things come together:\s*)/, "");
    const pieces = expression.split(/,\s*(?:and\s+)?(?:on top of both of those\s+)?(?=[a-z])|\s+and\s+(?=(?:their|the|this|it's|it is|either)\b)/);
    if (pieces.length > 1) return { all: pieces.map((piece) => condition(piece, quoted)) };
    throw cause;
  }
}

/** Convert supported spoken patterns to the documented rule AST. */
export function compileRule(text) {
  const quoted = [];
  const clean = text.replace(/"([^"]*)"/g, (_, value) => {
    quoted.push(value);
    return "@" + (quoted.length - 1) + "@";
  }).replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, " ").trim()
    .replace(/\s*\((?:transfers?, (?:mfs cash-outs?), card payments? or bill payments?|a transfer, mfs cash-out, card payment or bill payment)\)/g, "");

  const outcome = /\b(approve|hold|decline) it(?: for the analysts)? (?:as (?:an? )?|with )(account takeover|mule activity|social engineering scam|card testing|dormant reactivation|no fraud reason)(,? and freeze the account|, freeze the account)?\b/.exec(clean);
  const stop = /(?:,?\s+and |[.!]\s*(?:once that matches,\s*)?)(don't check any further rules|keep checking the rest)[.!]?$/.exec(clean);
  if (!outcome || !stop) throw new Error("Unrecognized outcome");
  const start = clean.slice(0, outcome.index).trim();
  const end = clean.slice(outcome.index + outcome[0].length, stop.index).trim();
  let spoken;
  if (start.startsWith("if ") && !end) spoken = start.slice(3).replace(/(?:,\s*)?\s+then$/, "");
  else if (!start && /^(?:when|if) /.test(end)) spoken = end.replace(/^(?:when|if) /, "");
  else throw new Error("Unrecognized condition placement");
  return {
    when: condition(spoken, quoted),
    then: {
      decision: outcome[1].toUpperCase(), reason: reasons.get(outcome[2]), freeze: Boolean(outcome[3]),
    },
    stop: stop[1].startsWith("don't"),
  };
}
