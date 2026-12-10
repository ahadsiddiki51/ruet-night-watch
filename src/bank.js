import { ack, error, inflows, outflows, ok } from "./protocol.js";
import { compileRuleset, runRules } from "./rules.js";

function moneyResponse(result, balance_after, actions = []) {
  const { decision, reason_codes, matched_rules = [], facts } = result;
  let explanation = decision + " (" + reason_codes.join(", ") + ")";
  if (matched_rules.length) explanation += ". Matched rules " + matched_rules.join(", ");
  const entries = Object.entries(facts ?? {});
  if (entries.length) {
    explanation += ". Facts " + entries.map(([name, value]) => name + "=" + JSON.stringify(value)).join(", ");
  }
  return ok({
    decision, reason_codes, matched_rules, actions, balance_after,
    ...(facts ? { facts } : {}),
    explanation: explanation + ".",
  });
}

export class Bank {
  history = [];
  events = new Map();
  fraudPayees = new Set();
  frozen = new Set();
  openHolds = new Map();
  hourlyHolds = new Map();

  constructor(config, compiler) {
    this.balances = new Map(config.accounts.map(({ account_id, balance }) => [account_id, balance]));
    this.capacity = config.hold_capacity_per_hour;
    this.compiler = compiler;
    this.ruleset = { default: config.rules.default, rules: [], keys: new Set() };
  }

  snapshot() {
    return {
      balances: [...this.balances], capacity: this.capacity, history: this.history,
      fraudPayees: [...this.fraudPayees], frozen: [...this.frozen],
      openHolds: [...this.openHolds].map(([seq]) => seq), hourlyHolds: [...this.hourlyHolds],
      ruleset: { ...this.ruleset, keys: [...this.ruleset.keys] },
    };
  }

  static restore(state, compiler) {
    const bank = new Bank({
      accounts: [], hold_capacity_per_hour: state.capacity, rules: { default: state.ruleset.default },
    }, compiler);
    bank.balances = new Map(state.balances);
    bank.history = state.history;
    bank.events = new Map(state.history.map((event) => [event.seq, event]));
    bank.fraudPayees = new Set(state.fraudPayees);
    bank.frozen = new Set(state.frozen);
    bank.openHolds = new Map(state.openHolds.map((seq) => [seq, bank.events.get(seq)]));
    bank.hourlyHolds = new Map(state.hourlyHolds);
    bank.ruleset = { ...state.ruleset, keys: new Set(state.ruleset.keys) };
    return bank;
  }

  async process(event) {
    let response;
    if (event.type === "SESSION_START" || event.type === "RULES_UPDATE") {
      const source = event.type === "SESSION_START" ? event.config.rules : event.rules;
      try {
        this.ruleset = await compileRuleset(source, this.compiler);
        response = ack();
      } catch {
        response = error(422, "COMPILATION_FAILED");
      }
    } else if (inflows.has(event.type)) {
      const balance = this.adjust(event.account_id, event.amount);
      response = moneyResponse({ decision: "APPROVE", reason_codes: ["NONE"] }, balance);
    } else if (outflows.has(event.type)) {
      response = this.debit(event);
    } else {
      if (event.type === "ANALYST_VERDICT") this.applyVerdict(event);
      response = ack();
    }
    this.history.push(event);
    this.events.set(event.seq, event);
    return response;
  }

  adjust(account, amount) {
    const available = this.balances.get(account) + amount;
    this.balances.set(account, available);
    return available;
  }

  creditInternal(event) {
    if (event.type === "TRANSFER" && event.rail === "INTERNAL") {
      this.adjust(event.counterparty.account_id, event.amount);
    }
  }

  debit(event) {
    const { account_id, amount } = event;
    const balance = this.balances.get(account_id);
    if (this.frozen.has(account_id)) {
      return moneyResponse({ decision: "DECLINE", reason_codes: ["ACCOUNT_FROZEN"] }, balance);
    }
    if (balance < amount) {
      return moneyResponse({ decision: "DECLINE", reason_codes: ["INSUFFICIENT_FUNDS"] }, balance);
    }

    const result = runRules(this.ruleset, event, this);
    if (result.decision === "HOLD") {
      const hour = event.ts.slice(0, 13);
      const used = this.hourlyHolds.get(hour) ?? 0;
      if (used >= this.capacity) {
        result.decision = "APPROVE";
        result.reason_codes = ["HOLD_CAPACITY_EXCEEDED"];
      } else {
        this.hourlyHolds.set(hour, used + 1);
        this.openHolds.set(event.seq, event);
      }
    }

    const actions = [];
    if (result.decision === "DECLINE") {
      if (result.freeze) {
        this.frozen.add(account_id);
        actions.push({ type: "FREEZE", account_id });
      }
    } else {
      this.adjust(account_id, -amount);
      if (result.decision === "APPROVE") this.creditInternal(event);
    }
    return moneyResponse(result, this.balances.get(account_id), actions);
  }

  applyVerdict({ ref_seq, verdict }) {
    const original = this.events.get(ref_seq);
    if (verdict === "FRAUD" && original?.type === "TRANSFER") {
      this.fraudPayees.add(original.counterparty.account_id);
    }
    const held = this.openHolds.get(ref_seq);
    if (!held) return;
    this.openHolds.delete(ref_seq);
    if (verdict === "FRAUD") this.adjust(held.account_id, held.amount);
    else this.creditInternal(held);
  }
}
