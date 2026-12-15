# Bootstrap supervisor contract — local revalidation candidate

This tooling change does not authorize Production execution or retry. The frozen
V4 SQL remains unchanged. Migrations 001/002 are separate authorizations.

## Supported operator entry (DO NOT RUN without separate approval)

`node scripts/sec-production-bootstrap-supervisor.mjs --execute`

`sec-production-bootstrap.ts` is now a private worker. Direct invocation refuses
before importing application modules. There are no environment or CLI overrides
for worker selection, deadlines, injection, retries or SQL.

The plain-JavaScript supervisor imports Node built-ins only. It starts one worker
with the react-server condition and tsx registration, not inherited NODE_OPTIONS.
Application imports are dynamic and behind the worker's IPC handshake. Worker
stdout/stderr are drained and discarded; never displayed or retained. The
supervisor reconstructs output from exact-shape allowlisted IPC records.

## Public terminal envelope

Exactly one JSON line contains `status`, `verificationRequired`, `failureStage`,
`validatedErrorCode`, `stageDurationMs`, and a separate `cleanup` object with
`status`, `validatedErrorCode`, `durationMs`. Durations are finite nonnegative
integer milliseconds, not timestamps. No raw errors or database records appear.

Transaction statuses retain their meaning. SUCCESS_COMMITTED has null failure
diagnostics. The first execution error survives rollback and cleanup failures.
UNKNOWN_COMMIT always requires verification. Worker loss after execution permission
without a validated terminal result is UNKNOWN_COMMIT; proven pre-execution
startup failure is REFUSED. Neither classification nor exit code permits retry.

## Two-way permission and pre-query refusal boundary

After INIT, the worker installs its permission gate before asynchronous local
preparation. It sends EXECUTION_REQUEST with a fresh 32-hex correlation nonce
(not a credential, database UUID, or public diagnostic). The supervisor validates
and echoes that nonce only in EXECUTION_ALLOWED; it never publishes it. This
rejects stale/early permission packets even if their delivery is delayed.
The supervisor synchronously records
executionMayStart=true BEFORE sending EXECUTION_ALLOWED. The worker waits for
that exact acknowledgement and claims it once before calling executeBootstrap().
A transport send callback never grants execution. Missing acknowledgement never
permits execution; malformed/out-of-order/duplicate permission received before
claim prevents entry. A late duplicate after legitimate entry disconnects the
coordination channel and cannot permit another entry; it cannot retroactively
undo an already-started operation and is handled conservatively by the supervisor.
There is no new execution or acknowledgement timeout and no retry. Permission is
internal coordination, not Production WRITE approval; existing approval checks
remain mandatory. Worker loss before permission is REFUSED; after permission it
is UNKNOWN_COMMIT unless a valid transaction result is already known.

PRE_EXECUTION_REFUSAL covers prepareBootstrap(), target matching, transaction
boundary and required marker checks inside executeBootstrap(), before any
pool.connect() attempt. These return a sanitized REFUSED result. The worker sends
the fixed PRE_EXECUTION_REFUSAL result message so this proven local refusal can
remain REFUSED even after permission. Generic exceptions after permission are
still UNKNOWN_COMMIT. CONNECT_OR_LATER_EXECUTION begins at pool.connect(); connect
failure retains FAILED_ROLLED_BACK semantics. SQL execution is unchanged.

Each supervisor invocation removes only its own output error listener. A failed
write callback retains it through the immediate Writable error turn, then removes
it before resolving the invocation. The protocol gate likewise removes its own
message/error/disconnect listeners on completion. Same-stream reuse accumulates
no listeners or transaction/cleanup state.

Cleanup statuses: POOL_END_OK, POOL_END_FAILED, POOL_END_TIMEOUT, NOT_REQUIRED.
They describe local cleanup only and never prove remote/backend resource state.

Exit codes: SUCCESS_COMMITTED + OK = 0; FAILED_ROLLED_BACK + OK = 2;
UNKNOWN_COMMIT = 3; REFUSED + OK/NOT_REQUIRED = 1. Cleanup failure/timeout
overrides only the process exit code to 3, never the transaction classification.

## Approved process-boundary changes

The cleanup deadline is 15,000 ms, starting only when the supervisor receives the
transaction result, before awaiting cleanup. It does not bound or interrupt
execution, COMMIT or rollback. The existing 15-second driver query timeout is
unchanged and is not a server-side cancellation guarantee.

Cleanup completion or timeout causes the supervisor to terminate the worker
without issuing SQL or restarting. On timeout, cleanup is POOL_END_TIMEOUT /
ETIMEDOUT. An early worker exit after a transaction result preserves that result
and reports cleanup failure. Open handles may be abandoned; remote cleanup is
not asserted. OS failure can prevent guaranteed process termination.

Only after cleanup is classified does the supervisor write the terminal line.
It waits for the output callback. A broken/undrainable output path is bounded by
a separate 15,000 ms ceiling and forces exit 3. A callback is not proof of durable
operator receipt. Missing/truncated output, power loss or lost process output
remains ambiguous: STOP, retain the original UUID, and use READ ONLY evidence.

The supervisor cannot sanitize failures before Node executes it (for example a
missing Node executable). Do not bypass the supervisor with the private worker.
Clear approval and role-secret variables in the parent shell after the process
returns under every outcome; a child cannot clear the parent environment.

## Local validation

- `node --test scripts/sec-production-bootstrap-supervisor.test.mjs`
- Relevant deterministic Bootstrap/observability/security tests, with all local
  database integration flags disabled.
- TypeScript and an isolated build with Production credentials absent.

`scripts/test-sec-bootstrap-operator.mjs` performs Bootstrap WRITE against a
disposable local PG18 database. It remains a separately authorized later step.
No Production retry or migration is authorized by passing these tests.
