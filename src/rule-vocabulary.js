const fields = [
  ['account.balance', /^(?:available |spendable |current |remaining )?(?:account )?balance$|could still spend|available funds/],
  ['txn.amount_pct_of_monthly_avg', /(?:percent|percentage|%) .*?(?:monthly average|average monthly)|amount .*(?:percentage|percent)|(?:monthly average|average monthly).* percent/],
  ['txn.geo_is_home', /(?:location|place|geo|city|district) (?:matches|equals|is (?:the same as|exactly)) .*?(?:home|usual)|whether .*?(?:home|usual) (?:city|district|location|geo)|(?:location|geo) match(?:es)?|at (?:the|their) (?:home|usual)/],
  ['txn.hour', /(?:dhaka|bangladesh|local) (?:clock )?hour|hour .*?(?:dhaka|bangladesh|clock)/],
  ['counterparty.confirmed_fraud', /(?:analyst|confirmed|known).*?fraud|fraud.*?(?:analyst|confirmed|known)|payee .*fraudster/],
  ['counterparty.first_seen_days', /days .*(?:first paid|first payment to)|(?:first paid|first payment to).*days/],
  ['counterparty.is_new', /(?:whether|if) .*?payee .*?new|^(?:new|first-time) payee$|^payee newness$|payee .*(?:never paid|not paid before)/],
  ['event.customer.account_age_days', /account age|age of .*account|days .*?(?:opened|account opening)/],
  ['event.customer.last_active_days', /days .*?(?:last active|since .*active|inactiv)|(?:days|length) of (?:inactivity|dormancy)|(?:inactivity|dormancy)(?: in days)?$/],
  ['event.customer.avg_monthly_out', /(?:average|usual) monthly (?:out|spend|payment)|monthly (?:outgoing|spend) average/],
  ['event.customer.age_band', /age band|age group|age range|^(?:customer )?age$/],
  ['event.customer.segment', /segment|^customer category$/],
  ['event.customer.home_geo', /(?:home|usual) (?:geo|place|city|district|location)/],
  ['event.customer.id', /^(?:customer(?: identifier| id)?|identity of the customer)$/],
  ['event.beneficiary.account_id', /(?:beneficiary|saved payee)(?:'s)? account/],
  ['event.beneficiary.bank', /(?:beneficiary|saved payee)(?:'s)? bank/],
  ['event.beneficiary.name', /(?:beneficiary|saved payee)(?:'s)? name|name of (?:the |this )?(?:saved )?(?:beneficiary|saved payee)/],
  ['event.counterparty.first_seen', /date .*?(?:first paid|first payment)|first (?:payee )?payment date/],
  ['event.counterparty.account_id', /(?:payee|recipient|counterparty)(?:'s)? account/],
  ['event.counterparty.bank', /(?:payee|recipient|counterparty)(?:'s)? bank|bank of (?:the |this )?(?:payee|recipient|counterparty)/],
  ['event.counterparty.name', /(?:payee|recipient|counterparty)(?:'s)? name|name of (?:the |this )?(?:payee|recipient|counterparty)/],
  ['event.account_id', /^(?:own |source |sender(?:'s)? |customer(?:'s)? |bank )?account(?: number| identifier| id)?$/],
  ['event.old_device_id', /old device|device before .*?change/],
  ['event.new_device_id', /new device|device after .*?change/],
  ['event.device_id', /^(?:(?:current |used )?device(?: used| identifier| id)?|device .*?used|device used (?:for|on|to) .+)$/],
  ['event.merchant.category', /merchant(?:'s)? (?:category|type)|what the merchant sells/],
  ['event.merchant.country', /merchant(?:'s)? country|country of .*merchant/],
  ['event.merchant.id', /^merchant(?: identifier| id)?$/],
  ['event.agent_id', /^(?:(?:mfs|cash-out) )?agent(?: identifier| id)?$|(?:id|identifier) of (?:the |this )?(?:mfs |cash-out )?agent/],
  ['event.card_id', /^(?:card(?: used| identifier| id)?|card .*?used)$|(?:id|identifier) of (?:the |this )?card/],
  ['event.entry_mode', /entry mode|card (?:payment )?mode|how .*card .*used/],
  ['event.biller_category', /bill(?:er)? (?:category|type)|kind of bill/],
  ['event.source_country', /(?:incoming )?remittance (?:source |origin )?country|country .*remittance/],
  ['event.source', /salary (?:source|payer)|who paid .*salary/],
  ['event.success', /^(?:whether .*?)?(?:login (?:attempt )?(?:success|worked|succeeded)|success of .*login)$/],
  ['event.method', /^(?:password )?reset method$|method .*?(?:password .*?reset|reset .*?password)/],
  ['event.ref_seq', /(?:earlier|referenced) (?:event )?(?:sequence|seq)|verdict .*?(?:reference|sequence)|sequence .*?(?:referred|referenced) .*?verdict/],
  ['event.verdict', /^(?:analyst(?:'s)? )?verdict$/],
  ['event.type', /^(?:event|transaction|payment) (?:type|kind)$|^(?:type|kind) of (?:event|transaction|payment)$/],
  ['event.amount', /^(?:(?:current|payment|transfer|transaction|cash-out|card payment) )?amount(?: in (?:whole )?taka)?$|^amount of (?:the |this )?(?:payment|transfer|transaction|cash-out|card payment)$/],
  ['event.rail', /^(?:(?:transfer|payment) )?rail$|^rail (?:used|chosen) .*?(?:transfer|payment)|^how .*?transfer .*?sent$/],
  ['event.memo', /^(?:(?:current|customer(?:'s)?|payment|transfer|transaction) )?(?:memo|memo text|note)$|^(?:memo|note) .*?(?:wrote|left|entered)\b/],
  ['event.geo', /^(?:(?:current|event|transaction|payment|transfer) )?(?:geo|location|city|district|place)$|where .*?(?:event|payment|transfer) .*?made/],
];

export function resolveFact(description) {
  const words = description.trim().replace(/^(?:the |this |their |customer's )+/g, '');
  if (/^(?:(?:the|this) )?customer's (?:identifier|id)$/.test(description.trim())) return 'event.customer.id';
  const minutes = /\b(\d+)\s*(?:-\s*)?minutes?\b/.exec(words)?.[1];
  const earlier = /\b(?:earlier|previous|latest|last|most recent|before|since|prior|already)\b/.test(words);
  const current = /\b(?:includ(?:ing|e|es)|count(?:ing|s)?|adding|plus|as well as) (?:this (?:one|event|payment|attempt|transfer|card|cash|charge|transaction)|(?:the )?current)|(?:current (?:event|payment|attempt|transfer|charge|transaction)|this (?:one|event|payment|attempt|transfer|card|cash|charge|transaction)) (?:also counts|is included|counts too)/.test(words)
    && !/(?:exclud|not count|not includ).*?(?:current|this)/.test(words);
  const distinct = /distinct|different|unique/.test(words);
  const total = /\bsum\b|total (?:amount|value|taka)|combined (?:amount|value)|amounts? .*?add/.test(words);
  const maximum = /largest|highest|maximum|biggest|greatest/.test(words);
  const login = /logins?|log(?:ged|ging)? in|sign[- ]?in|signed in/.test(words);
  const failed = /fail|unsuccessful/.test(words);
  const transfer = /transfers?|sent money/.test(words);
  const cash = /cash[ -]?outs?|cash withdrawals?/.test(words);
  const card = /card (?:payments?|charges?|transactions?)|same card/.test(words);
  const bills = /bill payments?|paid bills/.test(words);
  const outgoing = /outgoing payments?|money[- ]out|outflows?/.test(words) || transfer && cash && card && bills;
  const device = /(?:same|this|current) device|on (?:the |this )?device/.test(words);
  const account = /(?:same|this|source) account|(?:from|of) (?:the |their )?account/.test(words);
  const payee = /(?:same|this|current) (?:payee|recipient|destination)|(?:payee|recipient|destination) account|to (?:the )?payee/.test(words);
  const reset = /\bpassword .*?reset\b|\breset .*?password\b/.test(words);
  const change = /device chang|chang.*?device|switch.*?device/.test(words);
  const amountFilter = /(?:\b(?:at least|at most|no more than|less than|more than) \d+\b(?!\s*minutes?\b)|\b\d+\s*(?:taka\s*)?or (?:more|less)\b)/.test(words);
  const largeAttempt = /\bat least 10000\b|\b10000\s*(?:taka\s*)?or more\b/.test(words);
  const smallCard = /\b(?:at most|no more than) 100\b|\b100\s*(?:taka\s*)?or less\b/.test(words);

  if (/beneficiary|saved .*?payee/.test(words) && /minutes? since|minutes? .*?passed|elapsed|how long/.test(words)) {
    return 'counterparty.mins_since_beneficiary_add';
  }
  if (/minutes? since|minutes? .*?passed|elapsed|how long/.test(words)) {
    if (/sim (?:card )?(?:swap|replac)/.test(words)) return 'f.mins_since_sim_swap';
    if (change) return 'f.mins_since_device_change';
    if (reset) return 'f.mins_since_reset';
    if (login) return failed ? 'f.mins_since_fail' : 'f.mins_since_login';
    if (outgoing) return 'f.mins_since_out';
  }
  if (earlier && /memo|note/.test(words) && transfer) return cash ? 'f.last_out_memo' : 'f.last_memo';
  if (earlier && reset && /method/.test(words)) return 'f.last_reset_method';
  if (earlier && change && /new device|device .*(?:switched|changed) to/.test(words)) return 'f.new_device';

  if (minutes) {
    if (amountFilter) {
      if (largeAttempt && transfer && cash && device && minutes === '60' && !current) return 'f.dev_big_60m';
      if (smallCard && card && minutes === '10' && !current) return 'f.small_card_10m';
      return 'unknown';
    }
    if (outgoing && total) return current && minutes === '30' ? 'f.out_sum_30m_inc' : current ? 'unknown' : `f.out_sum_${minutes}m`;
    if (outgoing && !total) return current ? 'unknown' : minutes === '60' ? 'f.out_cnt_60m' : `f.out_count_${minutes}m`;
    if (distinct && payee && (transfer || /payers|senders|sending accounts/.test(words))) {
      if (current) return { 15: 'f.senders_15m', 30: 'f.cp_senders_30m', 60: 'f.senders_to_cp_60m' }[minutes] ?? 'unknown';
      return minutes === '60' ? 'f.payers_60m' : 'unknown';
    }
    if (minutes === '60' && transfer && login && total) return 'f.cust_amt_60m';
    if (minutes === '60' && distinct && login && transfer && device) return 'f.dev_people_60m';
    if (minutes === '60' && distinct && login && /devices/.test(words)) return 'f.devices_60m';
    if (login && failed) {
      if (current) return 'unknown';
      if (device) return minutes === '30' ? 'f.dev_fail_30m' : 'unknown';
      return minutes === '25' ? 'f.failed_25m' : `f.failed_logins_${minutes}m`;
    }
    if (cash && distinct && /agents/.test(words)) return minutes === '90' && current ? 'f.agents_90m' : 'unknown';
    if (cash && maximum) return minutes === '45' && !current ? 'f.cash_max_45m' : 'unknown';
    if (cash && !current && account && minutes === '10') return 'f.cashouts_10m';
    if (cash && !current && !account && minutes === '60') return 'f.cash_count_60m';
    if (card && maximum) return { '30:false': 'f.card_max_30m', '120:true': 'f.card_max_120m' }[`${minutes}:${current}`] ?? 'unknown';
    if (card && !current && !distinct) return { 5: 'f.card_cnt_5m', 10: 'f.card_count_10m', 15: 'f.card_txn_15m', 30: 'f.card_30m' }[minutes] ?? 'unknown';
    if (bills && !current) return minutes === '20' ? 'f.bills_20m' : 'unknown';
    if (transfer && !current && maximum) return minutes === '60' ? 'f.tr_max_60m' : 'unknown';
    if (transfer && !current && total && /(?:new|first[- ]time) payee|never paid|missing or null/.test(words)) return minutes === '90' ? 'f.out_new_sum_90m' : 'unknown';
    return 'unknown';
  }

  return fields.find(([, pattern]) => pattern.test(words))?.[0] ?? 'unknown';
}
