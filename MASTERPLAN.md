# Night Watch team master plan

Submit a public HTTPS API that validates incoming events, processes each night in sequence, translates the desk's live English rules, and returns the exact decision and balance for every event. Keep one Node.js process for the first release so every request for a night sees the same in-memory state.

## Ownership

| Owner | Workstream | Acceptance check |
| --- | --- | --- |
| **Ahad** | Own the HTTP contract, request validation, session isolation, gap handling, duplicate responses, and integration. Files are `src/server.js`, `src/protocol.js`, and `src/sessions.js`. | A 30-request wave cannot overdraw an account. A duplicate returns its cached decision after a rules update. A conflicting payload gets 409 and a dropped sequence becomes stale. A 400 leaves the slot available. |
| **Oywon** | Own English-to-rule compilation and evaluator behavior in `src/compiler.js` and `src/rules.js`. Expand wording coverage using Rule Language §§1.4–1.8 and build tests with independently authored paraphrases. Confirm how multiple matching decisions and reason codes merge. | The compiler handles outcome-first and condition-first rules, nested groups, negation, strict types, quoted lists, and undefined features. Failed updates return 422 and keep the previous rules. |
| **Kabir** | Own the ledger and feature coverage in `src/bank.js` and `src/facts.js`. Audit every keyword against the table and test holds, internal transfers, freezes, and analyst-confirmed payees. | A held transfer credits its receiver exactly once after LEGIT. FRAUD restores funds and flags the payee. Features see attempts before a rules update, honor exact window edges, and follow each definition's current-event rule. |
| **Mizan** | Own independent integration tests, hosting, and submission preparation. Set up HTTPS early, replay Night 0 against the host, build the README and video checklist, and hand the final URL and deployed SHA to the registered team leader. | The remote service passes the smoke test and stays online on one replica. The form details, repository access, deployed commit hash, AI disclosure, and video are ready before the deadline. |

## Integration contracts

- `compileRule(text, { signal })` returns or resolves to `{ when, then, stop }`. The condition follows the rule-language AST and `then` contains `decision`, `reason`, and `freeze`. The compiler throws on unsupported text. `compileRuleset` applies rule IDs, priority sorting, disabled-rule filtering, and a five-second translation deadline for the whole ruleset.
- `Bank.process(event)` accepts one validated event in sequence and resolves to `{ status, body }`. It owns balances, holds, freezes, payee fraud, and event history. The session queue owns response caching and skipped sequences.
- `readFact(keyword, event, bank)` returns a scalar, null, or undefined. The evaluator reads all enabled-rule facts before applying any money effects. The bank appends the event to history after the decision.
- Use [Night 0](problem_set/Night_Watch_Night_0.json) as a smoke test, then change rule wording, thresholds, accounts, and event order in new fixtures. Compare status, error, decision, reasons, matched rules, actions, balance, and facts. Check that each money response includes a faithful explanation.

## Release schedule in Bangladesh time

| Target on 10 December 2026 | Expected result |
| --- | --- |
| **7:15 PM** | Mizan has a public HTTPS instance serving the baseline. Each owner works against the contracts above. |
| **8:15 PM** | Merge the compiler, evaluator, ledger, and feature checks. Review unsupported wording and any specification questions that affect multiple matches. |
| **9:00 PM** | Run Night 0 on the host and test missing sequences, out-of-order waves, conflicting retries, concurrency, rule updates, and isolation against local fixtures. Confirm requests finish inside eight seconds. |
| **9:30 PM** | Freeze the release, verify the deployed commit hash, and record the explanation video. The registered team leader checks every field in the official form. |
| **9:45 PM** | Submit with time to confirm receipt before the 10:00 PM lock. Keep the deployment live and unchanged through 14 December at 10:00 PM. |

Prepare the team ID, public HTTPS base URL, GitHub repository, deployed commit hash, and explanation video. The ZIP specifies a 48-hour evaluation window and the official portal calls for uptime through the finalist announcement on 14 December. Keep the service live through the later date. Use a new contest repository and make it accessible to the organizers. Follow the round-specific guidelines and submission form distributed to your team. [Official submission portal](https://ruetcsefest2k27.xyz/#submit) · [Official rulebook](https://csefest.ruet.ac.bd/media/documents/2026-12/968f6c68-e94f-43de-a58d-06efd47c7ff7.pdf#page=5)

## Decisions to verify before release

- **Compiler coverage.** The baseline handles both phrasings in Night 0 and simple patterns. Oywon should prioritize paraphrases of the full keyword table. If the team uses a model, send only ruleset text to it, validate the returned AST, bound latency, and list the model in the README.
- **Multiple matches.** The baseline takes the strongest matched decision in the order DECLINE, HOLD, APPROVE and collects distinct fraud reasons in evaluation order. The PDFs describe ordering, stop, and default behavior but give no explicit merge rule or multi-match expected response. Confirm with the round-specific guidelines or organizer clarification if available.
- **Gap timing and duplicates.** The current gap timer uses elapsed server time from the earliest queued higher sequence and advances to the lowest buffered sequence when it expires. Duplicate comparison ignores JSON object key order and includes all payload fields. Exact repeats keep the original response, including 422.
- **Hosting state.** Use one continuously running process. A restart during grading loses active sessions. Add shared or durable storage only if the hosting setup requires it and the team can verify replay and locking before the release freeze.
