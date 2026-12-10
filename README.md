# Night Watch

Night Watch is the Byte City Mission 01 API. It applies live fraud rules to simulated bank events, keeps each night isolated, and returns a decision as part of the request.

## Run locally

Use Node.js 22 or newer. The service has no external package dependencies.

```sh
npm test
npm start
curl -fsS http://127.0.0.1:3000/health
```

The service accepts `GET /health` and `POST /decide`. It listens on `PORT` or defaults to `3000`. Run a single process and a single hosting replica because session state is in memory. A restart drops active sessions and their response caches.

The tests replay the supplied Night 0 fixture through the HTTP request handler. To replay it against a running instance over the network, set `NIGHT_WATCH_TEST_URL` to that instance's base URL before running `npm test`. The test generates a fresh session ID for each replay.

## Team handoff

See the [Night Watch team master plan](MASTERPLAN.md) for ownership, the release schedule, and submission requirements. The [problem statement](problem_set/Night_Watch_Problem_Statement.pdf) describes the API and ledger. The [rule language](problem_set/Night_Watch_Rule_Language.pdf) defines the supported facts and compiled rule shape.

The built-in compiler covers the practice night and a limited set of spoken patterns. It returns a compilation failure for unsupported wording. The API can accept an injected compiler through `createApp({ compiler })`.

## Stack and AI disclosure

The service uses Node.js, its HTTP server, and its test runner. OpenAI Codex assisted with reading the specification, planning, implementation, and tests. This baseline uses a deterministic parser at runtime.
