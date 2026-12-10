# Night Watch

Night Watch is the Byte City Mission 01 API. It applies live fraud rules to simulated bank events, keeps each night isolated, and returns a decision as part of the request.

## Run locally

Use Node.js 22 or newer. The service has no external package dependencies.

```sh
npm ci
npm test
npm start
curl -fsS http://127.0.0.1:3000/health
```

In Windows PowerShell, use `npm.cmd` and `curl.exe` if PowerShell blocks npm scripts or aliases `curl`.

The service accepts `GET /health` and `POST /decide`. It listens on `0.0.0.0` at `PORT` or defaults to `3000`. The tests replay the supplied Night 0 fixture, including out-of-order delivery and a duplicate. They also exercise spoken rule translation, concurrent debits, invalid events, gap handling, updates, and holds.

## Deploy and verify

Deploy the selected Git commit as a Node.js web service on a host that supplies a public HTTPS URL. For a standalone Node process, use `npm ci && npm test` as the build command, `npm start` as the start command, and `/health` as the health check. Run one instance because a process restart clears its in-memory sessions.

On Vercel, deploy the included Node function with an Upstash Redis database in the same region. Connect its production REST credentials as `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (the marketplace aliases `KV_REST_API_URL` and `KV_REST_API_TOKEN` also work). Redis shares the ledger, sequence queue, and cached responses across function instances. Each session expires seven days after its last write.

Run `npm run verify:release` to start an ephemeral local server and exercise `/health`, a 30-request burst, gap expiry, session isolation, retries, invalid requests, and a live ruleset update over HTTP. The verifier reports its longest request against the eight-second limit.

With the host running, replay Night 0 and run the release verifier over HTTPS. Both use fresh session IDs. The remaining regression tests still run locally.

```sh
NIGHT_WATCH_TEST_URL=https://your-host.example npm test
NIGHT_WATCH_TEST_URL=https://your-host.example npm run verify:release
```

```powershell
$env:NIGHT_WATCH_TEST_URL = 'https://your-host.example'
npm.cmd test
npm.cmd run verify:release
```

Record the deployed commit from the host's deployment record and turn off automatic deploys before submission. Keep that version online through 14 December 2026 at 10:00 PM Bangladesh time.

## API and rule language

The [problem statement](problem_set/Night_Watch_Problem_Statement.pdf) describes the API and ledger. The [rule language](problem_set/Night_Watch_Rule_Language.pdf) defines the supported facts and compiled rule shape.

The deterministic compiler maps spoken field and history descriptions to the documented facts. It handles typed comparisons, lists, substring matching, missing facts, grouped conditions, outcomes, and stop flags. Unsupported wording can fail compilation or map an unrecognized description to a missing fact. A failed update preserves the previous rules. The API supports compiler injection through `createApp({ compiler })`.

Rules run in priority order with a code-point ID tiebreaker. When several rules match before a stop, this implementation takes the strongest matching decision (`DECLINE`, `HOLD`, `APPROVE`) and emits distinct fraud reasons in evaluation order.

## Stack and AI disclosure

The service uses Node.js and its HTTP server and test runner. The standalone server stores sessions in memory, and the Vercel function uses Upstash Redis. OpenAI Codex assisted with specification review, planning, implementation, and tests. Rule compilation runs locally and requires no model API or credentials.
