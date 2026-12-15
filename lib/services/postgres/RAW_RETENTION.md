# PostgreSQL-only raw Form 4 retention and reconciliation

Opt-in server libraries only. No route, env defaults, SEC client invocation,
Production connection, runtime wiring, active-version promotion, or scheduler.

## Migration boundary

`migrations/002_sec_raw_retention.sql` remains the local adapter test artifact.
The separate `production/002_sec_raw_retention.sql` is enrolled as version 2 in
the formal Production manifest; only its provenance comment differs. Accepted
Bootstrap V2 and migration 001/checksums are unchanged. Production application
still requires privilege review, target verification and WRITE authorization.
The dedicated runner applies this SQL transactionally to a fresh random schema
on an isolated local PostgreSQL 18 instance. It creates no cloud resource.

- sec_raw_documents: immutable accession PRIMARY KEY, raw XML TEXT, SHA-256,
  UTF-8 byte length (max 2 MiB), explicit provenance JSONB, retained timestamp.
  SQL CHECK validates SHA-256 over UTF-8 and byte length without an extension.
  UNIQUE(accession, hash) supplies the processing FK target.
- sec_raw_processing: revision PRIMARY KEY (accession, parser, normalization,
  projection schema versions), raw accession/hash FK, processing state, steps,
  terminal projection, latest failure and retained failure observations.
  State/failure/projection CHECKs prevent publication of an incomplete projection.
  State/time index supports a future bounded operator reconciliation query.
- sec_raw_projection_transactions: revision FK, row ordinal and deterministic
  identity UNIQUE constraints, exact NUMERIC amounts, source row JSONB.
  These are versioned staging projections, NOT writes to legacy sec_transactions.
  Never aggregate across revisions or treat all versions as separate trades.
- refuse_sec_raw_mutation trigger blocks UPDATE, DELETE and TRUNCATE. It is not
  protection against an administrative owner disabling/dropping the trigger.

## Permission contract

Migration owner controls schema/tables/functions. No automatic role creation or
grants are embedded in this migration. Raw writer: schema USAGE and raw table
SELECT/INSERT only. Processor additionally needs processing SELECT/INSERT/UPDATE
and projection SELECT/INSERT. No raw UPDATE/DELETE/TRUNCATE, sequence privileges,
DDL, role administration or owner identity are required. Production grants and
default privileges must be reviewed separately; local tests use restricted roles.

## States and atomicity

FETCHED is an observation before durability; the first durable raw-retained
processing record contains fetched/raw_retained steps. A crash before that record
can leave raw evidence with no processing row; reconcile(accession) recreates it.
No claim is made that an uncommitted fetch is recoverable.

1. PostgresRawXmlStore atomically inserts immutable raw and provenance. Identical
   accession/hash is idempotent; hash mismatch returns INTEGRITY_CONFLICT. Source
   metadata contradictions fail closed. Retrieval/version observations do not
   rewrite initial evidence. Reads verify hash without rerunning today's parser.
2. RawXmlReconciliation reads retained evidence; no upstream download occurs.
   It recomputes parsed/normalized output and persists bounded processing steps.
3. A row lock serializes final publication. Financial rows plus terminal
   persisted/partial projection commit in ONE transaction. Failure rolls all of
   that transaction back; failed processing remains observable with raw retained.
4. Repeated terminal reconciliation returns existing output. Failures can resume
   from raw; prior failure observations remain. Concurrent workers may compute
   twice but cannot duplicate a revision's financial rows.

Parser failure/missing identifiers cannot become successful transactions. PARTIAL
is durable but never promoted to complete; derivative/holding-only support and
amendment reconciliation are unchanged. Missing historical resolver provenance
fails normalization rather than inventing a resolver decision.

COMMIT exceptions return UNKNOWN, never an assumed rollback. Operator inspects
raw/processing on a fresh connection first, then explicitly retries if appropriate.
No hidden retry loop is implemented. A raw-retained orphan is retained evidence,
not automatically deleted. No retention deletion or garbage collector is added.

## Version drift

Historical raw metadata is readable without the current parser. A different
parser/normalization/projection version requires explicit reprocess=true before
creating the current revision. Existing revisions stay intact. There is no active
revision pointer or automatic promotion. Current code only runs the current known
parser and projection schema; future versions require reviewed code/migrations.

## Local validation

Run `node scripts/test-sec-raw-postgres.mjs`. Requires the already-installed pinned
postgres:18 image and Docker Engine. Loopback-only random port, process marker,
dedicated database and temporary schema verify test target before mutations.
Ambient DB URLs/credentials and env files are not used. Container/tmpfs are removed
in finally; no other Docker resource is removed. Local trust auth is not cloud auth.

Run `node scripts/test-sec-migration-chain.mjs` for the actual formal execution
entry: reviewed Bootstrap V2, fresh 001+002, 001-to-002 upgrade, no-op rerun,
checksum/DDL/function/trigger failures and rollback. No database CREATE grant is
needed for the migrator when bootstrap already owns/created sec_app correctly.

Eight existing official SEC fixtures cover raw hash/process reinitialization,
reparse, amendments, multiple owners, footnotes and unsupported/partial documents.
Synthetic edge cases cover exact decimals, failure/rollback, concurrency and retry.
Acknowledgement loss wraps REAL PostgreSQL connections after successful COMMIT;
it is not full TCP response-loss verification. Backend termination tests verify
actual rollback of uncommitted financial rows. No SEC/OpenAI requests are used.

Remaining before pilot: review candidate migration/adapter, choose isolated
non-Production pilot DB and privileges, bounded operator tooling and explicit
approval for exact SEC requests (maximum one Form 4 and one Form 4/A). Production
remains unconfigured/unmodified by this slice.
