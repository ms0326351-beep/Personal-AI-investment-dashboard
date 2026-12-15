# Disposable supervisor PG18 acceptance harness

This is test infrastructure, not Production execution approval. Do not run the
PG18 suite until its execution is separately authorized.

`node scripts/test-sec-bootstrap-operator.mjs` is the future separately authorized
acceptance command. It runs ONLY `secBootstrapSupervisorOperator.test.ts`.
The legacy direct-runner tests are unchanged and available separately through
`node scripts/test-sec-bootstrap-direct.mjs`; that legacy fixture is NOT covered
by the new isolation acceptance and requires its own review/authorization.
The acceptance case spawns the actual
supported supervisor CLI, which launches the unchanged worker/permission gate.
No test import hook replaces the worker, SQL, driver or application modules.

Before constructing production-mode flags, the new fixture checks a local
Docker transport, creates a uniquely named container from the
pinned PG18 image, verifies its invocation-specific random ownership token,
immutable container ID, loopback-only random port and
tmpfs mounts, and connects READ ONLY to verify server version, database,
operator/session identity, empty self-grant and TLS authorization. DNS must
resolve only to 127.0.0.1. There is no caller-selected endpoint or remote fallback.

Transport allowlist is exact: Docker Desktop's local
`npipe:////./pipe/docker_engine` / `npipe:////./pipe/dockerDesktopLinuxEngine`, or
`unix:///var/run/docker.sock`, `unix:///run/docker.sock`, and numeric
`unix:///run/user/<uid>/docker.sock`. Unix paths must also stat as sockets.
Arbitrary authorities, TCP, SSH, query suffixes and path traversal are rejected.
After validation every Docker command pins `--host` to that endpoint. Before any
readiness/DB work, container.Image must equal the installed image.Id whose
RepoDigests contains the pinned postgres digest; Config.Image must equal the
immutable requested reference. No image pull is attempted.

The image must supply `bash` and `openssl`; absence fails closed during fixture
setup. A one-day self-signed localhost certificate/key is generated only in the
container's TLS tmpfs. Only its public certificate is copied to a unique OS temp
directory and supplied via NODE_EXTRA_CA_CERTS. Production TLS verification is
not disabled or patched. Local fixture trust authentication is not evidence of
Production password authentication.

Parent credentials are not read or copied. Child environments use a small OS
allowlist; NODE_OPTIONS, dotenv controls and external database settings are not
inherited. UUID/passwords are generated locally after runtime target proof;
production-mode flags exist solely to exercise guards against that proven local
target. No env files are loaded. Nothing is copied into parent environment or
repository config.

Parent PGHOST/PGHOSTADDR/PGPORT/PGDATABASE/PGUSER/PGPASSWORD/PGSERVICE/PGSERVICEFILE/
PGPASSFILE/PGSSL*, DATABASE_URL, TLS overrides and parent NODE_EXTRA_CA_CERTS are
excluded. Local pools also specify a disposable password, avoiding pgpass lookup.

Acceptance asserts one exact-shape sanitized terminal record, exit 0,
SUCCESS_COMMITTED, verificationRequired=true, null failure fields and
POOL_END_OK. A separate verification pool checks VERIFIED, local identity/hash,
ADMIN-only memberships, allowed types and actual default-privilege effects.
Default-privilege probe objects are rolled back. A second supervisor invocation
must return FAILED_ROLLED_BACK/PRE_INSPECTION/UNCLASSIFIED, POOL_END_OK, exit 2;
fresh verification must remain VERIFIED.

V4 has no CREATE TYPE, ALTER TYPE, GRANT ON TYPE or type-default-ACL contract.
The two metadata tables implicitly create their row/array types. Verification
checks only that exact inventory; it does not invent a new typacl policy or
claim that ordinary PostgreSQL default type USAGE has been revoked. Existing
table/function/sequence and default-privilege checks remain intact.

The preserved direct suite contains deterministic SQL-transformation failure,
rollback and acknowledgement-loss tests. Those injection wrappers cannot cross
the real supervisor process boundary without new injection machinery; they are
not claimed as supervisor-based SQL-body fault injection. The new supervisor
case proves duplicate-refusal rollback. Existing mocked supervisor tests cover
failure envelopes, worker loss and cleanup deadlines. No production semantics
were changed to add a fault injector.

Finally blocks close pools with a 15-second per-pool harness deadline (same scale
as the reviewed supervisor cleanup bound), then independently attempt container
and temp-directory cleanup even after pool failure/timeout. There is no new SQL
in shutdown. All test pools are registered so exceptional paths remain covered.
Before destructive removal the retained container ID is inspected again and its
ID, name and invocation token must match. Never remove by name. If docker run
fails before returning an ID, discover candidates using only the unique token
label, require exactly one candidate, then perform the same ID/name/token check.
Unknown ownership fails closed and leaves the container untouched.

Temporary public certificate directories are checked to remain inside the OS
temp root with the lifecycle prefix before recursive removal. Child-environment
fields are cleared. Private key
and DB data disappear with the container's tmpfs. Cleanup failure is separately
reported without replacing an already observed transaction result. Process/OS
termination can prevent finally execution; no absolute cleanup guarantee is
claimed for power loss. Never remove other containers or evidence volumes.

Docker commands have 15-second timeouts. Readiness alone may retry (at most 50
checks, a 30-second loop budget plus an in-flight bounded command); it cannot
invoke Bootstrap. Pool connection timeout is 3 seconds, driver queries 15 seconds.
The supervisor's existing 10-second connection / 15-second query settings and
transaction semantics are unchanged. Harness supervisor capture has a 120-second
timeout, no retries. Unix children are detached into a new process group and only
that group is killed; Windows uses taskkill /PID <spawned-pid> /T /F. Close/reaping
is bounded. OS denial of termination is a reported harness failure, not proof of
remote cleanup or a known transaction outcome. A complete validated terminal
record captured before timeout is retained separately from harness failure.

Numeric PID/PGID alone is never termination authority. `spawnOwnedProcess()`
creates an invocation-owned lifecycle bound to the exact ChildProcess reference,
original PID, spawn confirmation and the actual detached flag. It independently
tracks spawn, exit, close, error and exit/signal codes. Observing exit permanently
revokes numeric termination permission even when streams have not closed. The
central gate also rejects changed PID, known exit status, unknown spawn/group
ownership, prior attempt, disposed lifecycle or platform mismatch. It is checked
once on request and again in the final callback immediately before the action,
with no intervening await. Concurrent cleanup can issue at most one attempt.
No process ownership is rediscovered by looking up a reused number.

After the STOP-marker grace period, `gracefulStop()` reads the current lifecycle
again; an exit during that wait suppresses force termination. Termination refusal
is not proof a process remains live, and successful command completion is not
proof all descendants exited. Known-exited leaders are never used to kill a
stored PGID/PID later. Unproven reaping is reported separately and does not change
an observed Bootstrap transaction. Descendants that escape the owned group/tree
are not rediscovered or killed by process name. These are bounded, observed
lifecycle checks, not a claim of atomic OS process-state attestation.

All invocation-owned child/stream listeners, pending close/exit wait listeners,
abort handlers and timers are removed after completion. Caller-owned listeners
are preserved. Lifecycle state is instance-local, never reused between captures.

The fixture lifecycle has a 240-second cooperative abort timer. SIGINT/SIGTERM
handlers are invocation-owned and removed afterward. They stop new work, abort
supervisor capture and proceed to bounded cleanup. The outer entry has a
600-second fallback timeout. On interruption it writes a non-secret STOP marker
in its own unique temp directory; the test polls it, so Windows does not depend
on POSIX signal delivery to grandchildren. The entry allows 90 seconds for
cooperative cleanup before scoped tree termination. It removes its marker
directory afterward. SIGKILL, forced OS termination, crashes and power loss may
bypass finally; cleanup is not guaranteed in those cases. Driver timeouts are
client bounds, not guarantees of server cancellation.

All integration exceptions cross a fixed-stage sanitized boundary. Only validated
SQLSTATE/network code, local failure classification, observed transaction status
and independent cleanup status are public; no raw error/cause/stack is retained.
Pool idle errors are recorded as cleanup failure instead of unhandled logging.
The entry never forwards raw captured streams. No cleanup success can promote
UNKNOWN_COMMIT to success, and cleanup failure cannot rewrite a known transaction.

Local mocked tests (no Docker):

`node --test scripts/local-bootstrap-operator.test.mjs scripts/local-bootstrap-safety.test.mjs scripts/local-bootstrap-process.test.mjs scripts/local-bootstrap-pg18-fixture.test.mjs`

The real PG18 suite has deliberately not been executed in this implementation
checkpoint. Its runtime success, image tooling availability and cleanup remain
to be established by the separately reviewed execution.

## Immutable image lookup

Inspection and execution use `postgres@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722`.
`postgres:18` is informational only; never trusted or used as fallback.
Before creation resolve the immutable reference to a valid image ID, requiring
its expected RepoDigest and linux/amd64 metadata. Container runtime image ID must
match that resolved ID; Config.Image must be the immutable reference (canonical
docker.io/library spelling also accepted). PostgreSQL major 18 is independently
verified after startup, before Bootstrap. `--pull=never` remains: no automatic
pull and no required tag@digest lookup.

## Harness infrastructure result (no transaction reclassification)

The entry emits one sanitized JSON record. A bounded result.json file inside its
unique control directory transfers fixed metadata from the test process; raw
TAP/stdout/stderr are not forwarded or parsed. The file contains no identifiers,
credentials, UUIDs or SQL, and is removed with the control directory.

Fixture stages follow actual ordering: TLS_SETUP (host temp setup),
DOCKER_TRANSPORT, IMAGE_PRECHECK, CONTAINER_CREATE, CONTAINER_IDENTITY,
POSTGRES_READINESS, TLS_SETUP (public certificate copy/trust setup), PG18_VERSION,
FIXTURE_PROVISIONING, LOCAL_TARGET_PREFLIGHT, BLANK_STATE_PREFLIGHT,
LOCAL_TARGET_PREFLIGHT (final proof), CHILD_ENV_BUILD. Certificate generation
inside the detached container is not separately observable: failure before a
usable certificate may surface as readiness failure, not a proven TLS cause.
Existing verification/default-privilege/duplicate stages remain unchanged.
SUPERVISOR_START marks the point immediately before the accepted capture call;
SUPERVISOR_RESULT marks capture completion/terminal parsing. No worker protocol
or Production transaction logic is changed.

bootstrapExecution is NOT_STARTED, STARTED_UNPROVEN, or TERMINAL_RESULT_OBSERVED.
executionCount is 0 only before the supervisor boundary, otherwise UNKNOWN;
this interface does not prove actual executeBootstrap entry count, even on a
valid terminal result. Missing child evidence is conservatively unknown.
observedTransactionStatus preserves the latest validated transaction separately.
The first harness failure stage/code survives later cleanup failure.

cleanupStatus is NOT_REQUIRED, COMPLETED, PARTIAL, or FAILED. Container creation
is tracked as NOT_ATTEMPTED, ATTEMPTED_ID_UNPROVEN, ID_RETURNED, OWNERSHIP_PROVEN,
or UNKNOWN when child evidence is unavailable.
containerCleanup is NOT_REQUIRED, NOT_PROVEN, COMPLETED, or FAILED; a run without
a proven returned ID never claims container removal. Cleanup still uses the
original ID/name/token authority, never an unrelated container or name alone.
Only validated SQLSTATE/allowlisted network codes are emitted; numeric Docker
exit errors are UNCLASSIFIED, never inferred from raw stderr.

## Result-contract consistency and trusted local control directory

Missing, unreadable, malformed, truncated, oversized, extra-field or inconsistent
results fail at the parent ENTRY_RESULT boundary. Internal child stage is then
unknown, not SUPERVISOR_RESULT. Container creation is UNKNOWN, cleanup is
NOT_PROVEN, execution count is UNKNOWN, and no transaction status is invented.
NOT_ATTEMPTED is reserved for a proven pre-create source path; returned IDs do
not imply ownership, and OWNERSHIP_PROVEN remains historical evidence after
cleanup. No host-residue inference repairs an invalid result.

Exact schema validation is followed by cross-field validation. PASS requires:
null harness stage/error; TERMINAL_RESULT_OBSERVED; UNKNOWN execution count;
latest transaction FAILED_ROLLED_BACK (the expected duplicate refusal);
OWNERSHIP_PROVEN; acceptancePhase COMPLETED; both aggregate and container
cleanup COMPLETED; and a zero child exit without capture error. Exit zero alone
is never sufficient. Invalid records are rejected, not repaired into valid ones.

acceptancePhase follows the actual test: NOT_COMPLETED -> FIRST_VERIFIED after
first SUCCESS_COMMITTED plus identity/ACL/type/default-privilege checks;
DUPLICATE_VERIFIED after exact duplicate/refusal assertions; COMPLETED after the
post-duplicate VERIFIED check. Missing/out-of-order milestones cannot pass.
Cleanup failure retains these milestones and the original stage/transaction
without promoting the result to PASS.

Each entry mints a unique control-directory handle and reads only its fixed
result.json. Handles are instance-local; copied/forged handles cannot select
an old directory. The child writes once with exclusive-create semantics. The
write is not an atomic rename: normal parent reads follow child completion;
interrupted/partial writes are rejected. Reads are capped at 4097 bytes and
short reads are handled; data over 4096 bytes is never parsed.

This is a trusted-local-account harness, not tamper-proof IPC. Same-account
malicious filesystem tampering (including reparse-point replacement) is outside
its threat model. Unique directories, fixed paths and bounded/schema-checked
reads prevent accidental stale/cross-invocation consumption, not a hostile local
account. No cryptographic IPC or Production runtime dependency is introduced.

## Bounded capture and control-directory lifetime

Control deletion now requires either no child requested, a proven spawn failure
(no spawned child), or observed child close. reaping=NOT_PROVEN always denies
deletion, even if later close flags disagree. Missing capture evidence also
preserves the directory. Existing wait/termination deadlines and PID/PGID
permissions are unchanged; there is no retry or unbounded wait.

controlDirectoryCleanup is NOT_REQUIRED, REMOVED, PRESERVED_UNREAPED or FAILED.
PRESERVED_UNREAPED is intentional forensic residue, not successful cleanup:
aggregate cleanup becomes PARTIAL (or remains FAILED), outer acceptance fails,
and a later separately authorized read-only forensic step can inspect it.
No automatic deletion or sensitive absolute path is printed. New invocations
mint different control directories and cannot consume retained old records.

entryResultReason uses fixed values only: NONE; MISSING, READ_FAILED,
ZERO_BYTE, OVERSIZED, MALFORMED, SCHEMA_INVALID, SEMANTIC_INVALID (each prefixed
RESULT_); SPAWN_FAILED, TIMEOUT, SIGNAL, STREAM_FAILED, OUTPUT_LIMIT,
REAPING_NOT_PROVEN (each prefixed CAPTURE_); CHILD_TERMINATED_BEFORE_RESULT,
CHILD_EXIT_NONZERO, CONTROL_CLEANUP_FAILED, UNCLASSIFIED. Truncated JSON is
MALFORMED: no raw parse message is read. Terminated-before-result means no
usable validated result was recovered, not proof that no file was ever written.
Capture/reaping reasons take priority over transfer reasons when both exist.
Only error.code is read for ENOENT -> RESULT_MISSING; other read failures are
RESULT_READ_FAILED. Raw stderr/message/stack is never used for classification.

A valid child record is preserved even with nonzero child exit. Its first
stage/code, transaction, execution/container evidence and milestones remain
available, while localOperatorStatus=FAIL and exitCode=1 reject outer acceptance.
A child's harnessStatus=PASS alone therefore does not imply entry PASS.
Parent control cleanup failures are reported separately; they cannot erase an
existing child first failure or rewrite a Bootstrap transaction.

The previous delayed-close/late-writer defect is locally reproduced and fixed.
It is not established as the historical real PG18 failure's root cause.

## Independent child process evidence and formal startup regression

The entry terminal adds `childProcessOutcome`, a fixed enum:
`NOT_STARTED`, `SPAWN_FAILED`, `EXITED_ZERO`, `EXITED_NONZERO`, `SIGNALED`,
`CAPTURE_FAILED`, `UNKNOWN`.

`entryResultReason` answers: "What happened to result transfer?"
`childProcessOutcome` answers: "What process lifecycle outcome was proven?"
Neither field alone proves Bootstrap transaction state. RESULT_MISSING can
coexist with EXITED_ZERO or EXITED_NONZERO. Valid child transaction/failure
records survive nonzero exit and cleanup failure unchanged.

The mapping uses proven spawn failure or observed exit/close evidence, never
the parent's exit code. Capture failure without a proven disposition maps to
CAPTURE_FAILED; missing evidence maps to UNKNOWN. Capture retains only internal
exit evidence in addition to its existing fields; the public result emits only
the enum, never captured streams, resource identifiers or exception text.

The real entry now rejects a cwd other than the repository root before child
startup. It shares its exact tsx/preload/node:test/file argv with the startup
regression. No test-name pattern is added to the real entry.

The deterministic regression sets LOCAL_OPERATOR_STARTUP_ONLY=1 in its clean
child environment. This switch is never forwarded by the real entry. In the
formal test callback it requires NODE_ENV=test, blocked boundary evidence, a
valid control destination and absence of credentials. After callback entry it
asynchronously imports the actual operator/supervisor graph, then calls the real
withLocalOperator lifecycle with a test-only rejecting fixture factory. The
artifact check executes, the injected factory stops before actual fixture
creation, and the real reporter writes a schema-checked NOT_STARTED/FIXTURE
record before the expected rejection is asserted. This record is deliberately NOT a
successful PG18 acceptance record. Invalid seam configuration fails closed.
An additional test-only preload blocks PostgreSQL/network/subprocess boundaries
inside the node:test worker. It does not replace the formal test or import graph.

The former static test import crossed from tsx/CJS into the operator's async
ESM graph and reproduced ERR_REQUIRE_ASYNC_MODULE. The operator still statically
imports the real supervisor, including its unchanged guarded top-level await.
Only the formal TS test's operator import moves to await import() inside its
registered async callback; the real entry argv and supervisor remain unchanged.
The positive startup regression now proves registration, callback entry, async
dependency loading, fixture-boundary stop, lifecycle reporter, result validation,
child close and control cleanup. This is not historical proof of the previous
real invocation's missing-result cause, nor evidence that PG18 integration ran.

The blocking preload records only fixed test milestones in startup-evidence
inside the current control directory. These markers are separate from result.json,
contain no secrets/identifiers and are removed with normal control cleanup.
Negative regressions assert the exact milestone sequence for missing registration,
selection, preload/tsx/import failure, missing/invalid result destination and
startup seam/blocked-marker mismatch. The normal entry's clean environment does
not forward any startup-only switches, markers or evidence paths. No supervisor
execution logic, transaction/handshake semantics or frozen artifact is changed.

## Shared failure identity, TLS substeps and independent fixture cleanup

The formal TS test statically loads the fixture through tsx/CJS but dynamically
loads the operator through ESM. Those routes previously instantiated different
local-bootstrap-safety.mjs WeakSets. This lost fixture cleanup evidence even
though fixture cleanup had been attempted. It did not identify the historical
TLS failure itself.

local-bootstrap-failure-brand.cjs is an internal process-local identity anchor.
Its private WeakSet lives in the native CJS cache shared by require and ESM import.
Distinct safety module instances now recognize each other's factory-created
failures. Matching name/code/enumerable metadata or cloning a failure does not
brand an object. No global registry, environment override or metadata duck typing
is used. This is a local trusted-code boundary; it does not authenticate hostile
code already running inside the same process. The Production supervisor/worker
and application do not import this registry or local safety layer.

The exact child result schema adds four required sanitized fields:
- tlsLastCompletedStep: NONE / TEMP_CREATE / CERT_COPY / TRUST_READ / POOL_CREATE / UNKNOWN
- tlsFailedStep: NONE / TEMP_CREATE / CERT_COPY / TRUST_READ / POOL_CREATE / UNKNOWN
- tlsCleanup: NOT_REQUIRED / COMPLETED / FAILED / NOT_PROVEN
- fixturePoolCleanup: NOT_REQUIRED / COMPLETED / FAILED / NOT_PROVEN

TEMP_CREATE completes only after the host temp directory and trust-file path
are established. CERT_COPY completes only after the unchanged docker cp returns.
TRUST_READ completes after the existing host certificate read. POOL_CREATE
completes after constructor, cleanup tracking and listener registration; this is
NOT a TLS handshake. The first Node/pg query is still PG18_VERSION. The two
TLS_SETUP locations and all actual Docker/TLS/query operations stay in their
original order. A concrete failure retains the previous completed step and
records the active failed step; a TLS failure without an active step is UNKNOWN.
No paths, certificate/key material, tool streams or raw exception data are added.

Fixture cleanup now carries exact independently known pool/container/file outcomes
through branded errors to the outer operator. An acquired Pool is tracked before
listener registration so a listener failure cannot lose its cleanup reference.
Resources not acquired can be NOT_REQUIRED; successful cleanup is COMPLETED;
failed attempts are FAILED. Applicable cleanup without trusted completion evidence
stays PARTIAL / NOT_PROVEN. An ambiguous container creation is never upgraded to
proven removal merely because label lookup returns no match. The strict terminal
validator rejects false NOT_REQUIRED after known acquisition, inconsistent TLS
step pairs and aggregate cleanup that contradicts known resource failure/uncertainty.

The first failure stage/code, transaction evidence, childProcessOutcome and
ENTRY_RESULT control-directory lifecycle remain independent and unchanged.
The missing-result fallback uses UNKNOWN TLS steps and NOT_PROVEN fixture
cleanup. No retry, runtime TLS bypass, SQL/artifact change or new diagnostic
endpoint is introduced. The historical TLS_SETUP root cause remains unproven.

Deterministic tests cover genuinely distinct CJS/ESM safety instances, an actual
CJS-loaded mocked fixture crossing into the ESM operator, forged metadata,
completed/failed/unproven/not-applicable cleanup, original transaction evidence,
all four TLS failures, listener failure after Pool acquisition and ordered TLS
success. All external fixture filesystem/Docker/Pool work in these tests is mocked.

## Restricted shared failure constructor (supersedes the former registry API)

The previous singleton exported add(value), which allowed arbitrary objects to
be branded. This was a local trust-boundary defect, not a public-network issue.
That generic mutator has been removed. The shared CJS module now exports exactly:
createHarnessFailure and isHarnessFailure. The private WeakSet is inaccessible;
there is no add/brand/register/trust/mark export or global registry.

The shared constructor accepts stage, validated code, internal cleanup status,
an optional transaction observation and an exact evidence envelope. It constructs
a NEW Error internally after validation; no caller object is ever enrolled.
The safety.mjs failure() facade retains its existing code-only sanitization API
and delegates creation to this one constructor across both loader identities.

Inputs have fixed enum/code/numeric checks and exact shapes. Cleanup evidence
has only pools/container/files and the existing OK/FAILED/NOT_REQUIRED values.
Transaction evidence is either the existing injected-runner status-only summary
or the exact validated terminal shape; it is not Production execution permission.
The optional harnessResult snapshot has the existing exact 14-field public
contract, including bootstrapExecution/count/status, container/acceptance state,
TLS milestones and independent resource cleanup enums/consistency checks.
Unknown fields, accessors, symbols, unsupported prototypes and invalid statuses
are rejected without retaining or echoing input values.

Internally-created errors, metadata and copied nested evidence are frozen.
Code no longer appends fixture/resource cleanup or harnessResult to an existing
failure. Instead it creates a new validated failure carrying the known evidence.
The caller's input objects remain unbranded and changes to them do not alter the
trusted snapshots. Recognition remains process-local object identity, not shape.
A legitimate caller can request a fresh sanitized failure, as with the original
failure() API; it cannot attach identity to an existing arbitrary object.

Direct regressions assert the exact export surface, attempt every exported
operation against the same fake object, reject the former fabricated COMPLETED
cleanup bypass, check immutable snapshots and reject clones/prototype/getter
tricks. The genuine dual-loader fixture/operator and cleanup propagation tests
remain. This correction does not change the accepted TLS milestones, Pool
tracking, Docker/TLS/query order, Production supervisor/worker or SQL artifacts.

### Image-precheck evidence

The fixed fields `imagePrecheckLastCompletedStep` and `imagePrecheckFailedStep` identify immutable lookup, JSON parse, image count, image ID, RepoDigest, OS and architecture checks. Successful inspection ends at COMPLETED/NONE. Before inspection both are NONE; unavailable child evidence remains UNKNOWN/UNKNOWN.

No separate daemon probe is added: a daemon/transport failure during inspect is conservatively IMMUTABLE_LOOKUP. Lookup failure alone does not prove the image is missing. Daemon unavailability and identity mismatch are distinct possibilities. No image pull occurs automatically; there is no mutable fallback. RepoDigest and image ID remain independent evidence.

### Pre-supervisor evidence boundary

CONFIGURATION, ARTIFACT, FIXTURE, TLS_SETUP (both occurrences), DOCKER_TRANSPORT, IMAGE_PRECHECK, CONTAINER_CREATE, CONTAINER_IDENTITY, POSTGRES_READINESS, PG18_VERSION, FIXTURE_PROVISIONING, LOCAL_TARGET_PREFLIGHT, BLANK_STATE_PREFLIGHT and CHILD_ENV_BUILD first failures require NOT_STARTED, executionCount=0, null transaction and NOT_COMPLETED acceptance. One closed local-only validator enforces these fields for result validation and trusted snapshots.

Resource evidence remains separate: CONTAINER_CREATE may retain ATTEMPTED_ID_UNPROVEN (or ID_RETURNED if failure occurs after ID notification); CONTAINER_IDENTITY may retain ID_RETURNED; readiness and later fixture stages retain OWNERSHIP_PROVEN. Initial TLS may have no resources, while later TLS can retain an owned container and applicable Pool cleanup. Cleanup states reflect actual evidence; this helper does not rewrite them.

CHILD_ENV_BUILD precedes the body and supervisor request. SUPERVISOR and SUPERVISOR_START are excluded: onStart marks starting before process capture, and duplicate verification can already have prior transaction evidence. STARTED_UNPROVEN/UNKNOWN and known terminal evidence must remain conservative there. Unknown stages are rejected; no lexical or numeric ranks are accepted.

### Public certificate export from tmpfs

CERT_COPY now runs argv-only docker --host <validated-local-host> exec <owned-container-id> cat /local-tls/server.crt. It never exports server.key and has no docker-cp fallback or retry. The dedicated capture retains exact Buffer bytes, limits stdout/stderr to 8192 bytes and times out after 15 seconds. Empty, oversized, malformed, truncated, multi-certificate or trailing-payload output is rejected. Node X509Certificate validates the single public certificate before an exclusive mode-0600 write to the invocation TLS directory's local-ca.pem. TRUST_READ remains a separate subsequent read; POOL_CREATE still proves construction only. All material is removed by the existing owned-resource cleanup.
