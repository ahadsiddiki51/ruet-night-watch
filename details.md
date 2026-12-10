# Night Watch API Details

This service is an HTTP API, not a web application. It has two routes: `GET /health` and `POST /decide`. Every bank event, including session starts and rule updates, is submitted to `/decide`.

## Run locally

Requirements: Node.js 22 or newer.

```powershell
npm test
npm start
```

The server listens on port `3000` by default, or on the port in the `PORT` environment variable. It binds to `0.0.0.0`.

Open `http://localhost:3000/health` in a browser to check that the server is running. Use Thunder Client, curl, or another HTTP client for `POST /decide`; opening that route in a browser sends a `GET` and returns `404 NOT_FOUND`.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Readiness check. Returns HTTP 200 and `{"status":"ok"}`. |
| `POST` | `/decide` | Submit one event as a JSON object and receive its response as JSON. |

Any other method/path combination returns HTTP 404:

```json
{"error":"NOT_FOUND"}
```

### Health check

Request:

```http
GET /health
```

Response (`200 OK`):

```json
{"status":"ok"}
```

### Submit an event

Request:

```http
POST /decide
Content-Type: application/json
```

Every event uses this envelope:

| Field | Type | Details |
| --- | --- | --- |
| `session_id` | string | Identifies one simulated night. Different IDs have isolated state. |
| `seq` | positive integer | Event sequence number. Sequence 1 must be `SESSION_START`. |
| `type` | string | One of the event types below. |
| `ts` | timestamp | Event time, whole seconds, format `YYYY-MM-DDTHH:mm:ss+06:00`. |
| `received_at` | timestamp | Same format; must not be earlier than `ts`. |

Unknown extra fields are ignored. Timestamps use Bangladesh time (UTC+06:00). Event `ts` values strictly increase with `seq`; `received_at` values can arrive out of order.

## Event types

These are event types for `POST /decide`, not separate URLs. Unless noted, listed fields are required.

| `type` | Fields |
| --- | --- |
| `SESSION_START` | `config` (see below) |
| `SESSION_END` | None |
| `RULES_UPDATE` | `rules` (a complete ruleset; see below) |
| `LOGIN` | `customer`, `device_id`, `geo`, `success` |
| `SIM_SWAP` | `customer` |
| `DEVICE_CHANGE` | `customer`, `old_device_id`, `new_device_id` |
| `PASSWORD_RESET` | `customer`, `device_id`, `method` |
| `BENEFICIARY_ADD` | `customer`, `beneficiary` |
| `TRANSFER` | `customer`, `account_id`, `amount`, `rail`, `device_id`, `geo`, `counterparty`; `memo` is optional and may be null |
| `MFS_CASHOUT` | `customer`, `account_id`, `amount`, `agent_id`, `geo`; `memo` is optional and may be null |
| `CARD_TXN` | `customer`, `account_id`, `amount`, `card_id`, `merchant`, `entry_mode` |
| `BILL_PAY` | `customer`, `account_id`, `amount`, `biller_category` |
| `SALARY_CREDIT` | `customer`, `account_id`, `amount`, `source` |
| `REMITTANCE_IN` | `customer`, `account_id`, `amount`, `source_country` |
| `ANALYST_VERDICT` | `ref_seq`, `verdict` |

### Shared request objects

`customer`:

```json
{
  "id": "C-113",
  "segment": "SALARIED",
  "age_band": "26-35",
  "account_age_days": 1460,
  "last_active_days": 1,
  "avg_monthly_out": 30000,
  "home_geo": "Rajshahi"
}
```

Allowed `segment` values: `STUDENT`, `SALARIED`, `BUSINESS`, `ELDERLY`, `EXPAT_FAMILY`, `GENERAL`.
Allowed `age_band` values: `18-25`, `26-35`, `36-45`, `46-59`, `60+`.
The three day/amount fields are non-negative integers.

`beneficiary` has string fields `account_id`, `bank`, and `name`.

`counterparty` has string fields `account_id`, `bank`, and `name`, and a required `first_seen` field. `first_seen` is a valid `YYYY-MM-DD` date or `null`.

`merchant` has string fields `id`, `category`, and `country`.

Money `amount` values must be positive safe integers. `account_id` for a money event must be configured for the session. For an `INTERNAL` transfer, the counterparty account must also be configured.

Allowed `TRANSFER.rail` values: `NPSB`, `BEFTN`, `RTGS`, `INTERNAL`.
Allowed `CARD_TXN.entry_mode` values: `ONLINE`, `POS`.
Allowed `ANALYST_VERDICT.verdict` values: `FRAUD`, `LEGIT`. `ref_seq` identifies an earlier event in the same night.

### Starting a session

Send `SESSION_START` as sequence 1. Its `config` contains the night window, hold capacity, gap timeout, account balances, and initial ruleset:

```json
{
  "session_id": "demo-001",
  "seq": 1,
  "type": "SESSION_START",
  "ts": "2026-12-10T20:25:00+06:00",
  "received_at": "2026-12-10T20:25:00+06:00",
  "config": {
    "night_start": "2026-12-10T20:25:00+06:00",
    "night_end": "2026-12-11T04:00:00+06:00",
    "hold_capacity_per_hour": 10,
    "gap_timeout_ms": 1500,
    "accounts": [
      {"account_id": "A-113", "customer_id": "C-113", "balance": 1000}
    ],
    "rules": {
      "version": "demo",
      "default": {"decision": "APPROVE", "reason": "NONE"},
      "rules": []
    }
  }
}
```

Each account has string `account_id` and `customer_id`, and a non-negative integer `balance`. Account IDs must be unique within the session. `night_end` must not be earlier than `night_start`. `hold_capacity_per_hour` and `gap_timeout_ms` are non-negative integers.

A ruleset has a `default` decision/reason and a `rules` array. Each rule has an `id`, numeric `priority`, boolean `enabled`, and English `text`. Rules are translated when the session starts or a `RULES_UPDATE` is processed.

`default.decision` is `APPROVE`, `HOLD`, or `DECLINE`. `default.reason` is `ACCOUNT_TAKEOVER`, `MULE_ACTIVITY`, `SOCIAL_ENGINEERING_SCAM`, `CARD_TESTING`, `DORMANT_REACTIVATION`, or `NONE`.

### Updating rules

`RULES_UPDATE` replaces the complete active ruleset. For example, this event installs a ruleset with no explicit rules:

```json
{
  "session_id": "demo-001",
  "seq": 3,
  "type": "RULES_UPDATE",
  "ts": "2026-12-10T20:27:00+06:00",
  "received_at": "2026-12-10T20:27:01+06:00",
  "rules": {
    "version": "demo-2",
    "default": {"decision": "APPROVE", "reason": "NONE"},
    "rules": []
  }
}
```

Successful rule updates return the standard `ACK` response. If the English cannot be compiled, the API returns `422 COMPILATION_FAILED`; that sequence is consumed, and the previous ruleset remains active.

### Example transfer

After the start event, send the transfer with the same `session_id` and the next sequence number:

```json
{
  "session_id": "demo-001",
  "seq": 2,
  "type": "TRANSFER",
  "ts": "2026-12-10T20:26:00+06:00",
  "received_at": "2026-12-10T20:26:01+06:00",
  "customer": {
    "id": "C-113",
    "segment": "SALARIED",
    "age_band": "26-35",
    "account_age_days": 1460,
    "last_active_days": 1,
    "avg_monthly_out": 30000,
    "home_geo": "Rajshahi"
  },
  "account_id": "A-113",
  "amount": 250,
  "rail": "NPSB",
  "device_id": "D-1",
  "geo": "Dhaka",
  "counterparty": {
    "account_id": "X-771",
    "bank": "Eastern Bank",
    "name": "Demo Payee",
    "first_seen": null
  }
}
```

With the example default ruleset above, an approved transfer response looks like:

```json
{
  "decision": "APPROVE",
  "reason_codes": ["NONE"],
  "matched_rules": [],
  "actions": [],
  "balance_after": 750,
  "facts": {},
  "explanation": "APPROVE (NONE)."
}
```

## Responses

Successful requests return JSON. Every non-money event normally returns HTTP 200 with:

```json
{
  "decision": "ACK",
  "reason_codes": ["NONE"],
  "matched_rules": [],
  "actions": []
}
```

Money responses include `decision`, `reason_codes`, `matched_rules`, `actions`, `balance_after`, and a human-readable `explanation`. When a request reaches the rule engine, `facts` includes the enabled rules' non-event facts. A decline can include a `FREEZE` action; a hold reserves funds until an analyst verdict. A `LEGIT` verdict captures a held transfer, and a `FRAUD` verdict releases it and records the transfer payee as confirmed fraud. An approved `INTERNAL` transfer credits its receiving account; a held internal transfer credits it only after a `LEGIT` verdict.

## Errors and status codes

| HTTP status | Error | Meaning |
| --- | --- | --- |
| `400` | `MALFORMED_JSON` | Body is not valid JSON or is not a JSON object. |
| `400` | `MISSING_FIELD` | Required field is absent or null. |
| `400` | `INVALID_FIELD` | Field has an invalid type, value, timestamp, or event/sequence combination. |
| `400` | `UNKNOWN_TYPE` | Event type is not supported. |
| `400` | `UNKNOWN_SESSION` | No session has been started for this `session_id`. |
| `400` | `UNKNOWN_ACCOUNT` | Money event account, or an internal-transfer receiving account, is not configured. |
| `409` | `PAYLOAD_MISMATCH` | A repeated sequence number has a different payload. |
| `409` | `STALE_SEQ` | Event arrives after the sequence slot was given up. |
| `422` | `COMPILATION_FAILED` | English rules could not be compiled during `SESSION_START` or `RULES_UPDATE`. The sequence is consumed. |
| `404` | `NOT_FOUND` | The method/path is not one of the two supported routes. |
| `500` | `INTERNAL_ERROR` | Unexpected decision-processing error. |

Invalid `400` events do not consume their sequence slot. Exact duplicate events return their original response. Events are processed in sequence order; when a sequence gap lasts longer than the configured timeout, processing advances to the lowest buffered sequence. Each `session_id` keeps independent in-memory state.

The problem specification sets an eight-second per-request timeout. The configured `gap_timeout_ms` controls how long the service waits for a missing sequence; it is not the HTTP timeout.

## Test against a running server

The test suite replays the Night 0 fixture locally:

```powershell
npm test
```

To replay it against a reachable server, set `NIGHT_WATCH_TEST_URL` to the base URL before running the tests. The service uses in-memory session state, so run one server process and one hosting replica; restarting it clears active sessions.
