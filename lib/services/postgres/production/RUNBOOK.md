# Production migration foundation

This is a reviewed execution artifact, not authorization to touch production.
LOCAL REHEARSAL VERIFIED does not mean PRODUCTION VERIFIED. No application
route imports these tools. No startup migration, provider API, or environment
file loading is included.

## Inventory and ownership

- `production/manifest.v1.json` lists the only application migrations allowed by
  the production entry: `production/001_sec_ingestion.sql`, followed by
  `production/002_sec_raw_retention.sql` (dependency: sec_ingestion_v1).
- `production/PRODUCTION_BOOTSTRAP_V4.sql` is the proposed separate ADMIN bootstrap,
  never executed by the migration runner. Replace its UUID and password
  placeholders locally only after separate approval. Generate distinct passwords.
- `../identity.sql`, `../permissions.v1.sql`, and
  `../migrations/*.sql` remain local/test/rehearsal artifacts;
  they are not automatically adopted into the production manifest.
- Test reset and logical restore SQL remain test-only. Never execute test runners
  against production. The production identity blocks destructive test tooling.

Admin owns `sec_admin` and the identity table. The dedicated migrator owns
`sec_app` and migration-created objects. Runtime owns neither and has no role
membership. Runtime gets identity SELECT, schema USAGE, filings
SELECT/INSERT/UPDATE, transactions SELECT/INSERT/DELETE (failed-retry child
replacement), and attempts SELECT/INSERT. No broad DELETE or sequence grants:
GENERATED ALWAYS identity audit insertion works without sequence privileges.
Default privileges are set for the actual migrator owner, revoke PUBLIC grants,
and do not grant blanket runtime DML on future tables. Each future migration
must specify reviewed table grants; objects created by another owner require a
new ownership review. No runtime schema CREATE or database CREATE/TEMP.

## First-touch and restore gates

1. Confirm isolated production project/branch/database and PG18 manually;
   provider project/branch cannot be proved by PostgreSQL identity alone.
2. Review exact bootstrap, manifest, artifact bytes, ownership, privilege matrix,
   restore capability, restore-point retention and forward-fix strategy.
   Verify provider PITR/branch restoration and credential/TLS handling separately.
   Local logical restore and trust auth prove neither Neon PITR nor Neon auth.
3. With separately authorized, process-scoped ADMIN Direct credentials, run
   **only** the read-only preflight. Missing identity must fail without creating
   anything. Stop and report; it does not authorize automatic bootstrap.
   Use explicit discovery mode for an uninitialized target, not verify mode.
4. After separate write approval, administer bootstrap manually; inspect identity
   and restricted roles, then repeat read-only preflight. Do not print credentials.
5. Before migration, record a usable restore point and recovery procedure. Secure
   backups must include role/ownership recreation and identity verification. A
   restore is an explicit, separately reviewed operation, never a test cleanup.
6. Use dedicated migrator Direct credentials. With bootstrap-created sec_app,
   the runner skips CREATE SCHEMA; do not grant database CREATE. Missing schema
   is a preflight failure, not permission to bypass bootstrap or widen privileges.
7. Execute the write entry only with all four approval flags YES. Verify history
   version/name/checksum, ownership and negative permissions. Re-run read-only
   preflight; stop before runtime wiring. Version 2 does not automatically grant
   raw-writer/processor/application privileges; those require separate review.

## Tool boundaries

Read-only discovery: `pnpm exec tsx --conditions=react-server scripts/sec-production-preflight.ts --mode discovery`

Read-only verification: `pnpm exec tsx --conditions=react-server scripts/sec-production-preflight.ts --mode verify`

Write: `pnpm exec tsx --conditions=react-server scripts/sec-production-migrate.ts`

Discovery requires process-scoped DATABASE_ENV=production, DB_EXPECTED_DATABASE
(independently confirmed database name), and DATABASE_DIRECT_URL; no expected
UUID is required or auto-adopted. Verify and migration require DATABASE_ENV,
DB_EXPECTED_INSTANCE_ID and DATABASE_DIRECT_URL. Never use NEXT_PUBLIC variables. Direct credentials
must not be exposed to Netlify application runtime. Runtime DATABASE_URL must
be a distinct restricted pooled credential; no runtime wiring is done here.

Write entry requires SEC_MIGRATION_WRITE_APPROVED,
SEC_RESTORE_CAPABILITY_REVIEWED, SEC_RESTORE_POINT_REVIEWED and
SEC_FORWARD_FIX_REVIEWED, each exactly YES. These attestations are operator
gates, not automated proof that backup or restoration works.

Preflight uses BEGIN READ ONLY and ROLLBACK, server-enforced statement and idle
timeouts, identity checks, role flags/membership/ownership checks, and safe
metadata only. It accepts no SQL or migration path. The write entry accepts no
arbitrary migration list; files absent from the manifest never execute. There
are no force/skip-identity/ignore-checksum/destructive bypass switches.

## Discovery and operator UUID lifecycle

The UUID is application-defined, not a Neon project/branch ID or a native
PostgreSQL server ID. Operator generates it before provisioning and saves it
outside the repository in a secure operational record. No official UUID is
generated, stored or substituted by these tools.

First discovery does not require the UUID. A fully absent identity namespace
with no sec_app/history state returns NOT_BOOTSTRAPPED and stops successfully;
this does not verify the provider project/branch or authorize any write.
Incomplete schemas, malformed tables/rows, permission/auth/connection errors,
environment/database/version mismatches fail with allowlisted categories.
Existing valid marker returns IDENTITY_PRESENT_NOT_VERIFIED, never VERIFIED;
the observed UUID is neither output nor adopted. A missing expected UUID cannot
be bypassed through discovery to perform migration or start runtime.

After NOT_BOOTSTRAPPED, STOP and obtain separate WRITE approval. Bootstrap
uses the pre-recorded UUID. Subsequent verify, migration and runtime use that
same DB_EXPECTED_INSTANCE_ID and must fail on mismatch/missing/invalid UUID.
Do not regenerate an ID to make verification pass. Discovery uses only metadata
and marker SELECTs inside server-enforced READ ONLY, with no bootstrap imports.

## Artifact immutability and failure recovery

UTF-8 SQL bytes are SHA-256 checked before DB access. Preserve LF bytes in Git.
Manifest versions/orders must be contiguous; dependencies must already appear.
History must match the current manifest exactly. Never edit an applied migration;
add a reviewed forward migration and corresponding checksum/entry instead.
The SQL guard lexes strings, quoted identifiers, nested comments and tagged
dollar bodies. Function-body BEGIN/END do not control the outer transaction.
Top-level transaction commands (including after a semicolon) are rejected before
connecting. Unterminated lexical structures fail closed; remaining SQL grammar
is checked by PostgreSQL inside the transaction. SQL is sent unchanged, not split
into statements for execution. Standard string semantics are pinned by the runner.
DDL, history and grants run atomically. A pre-COMMIT error rolls back. An
acknowledgement failure is UNKNOWN: inspect history over a fresh connection,
do not assume rollback or blindly reset/retry. No automatic down migration.

## Still blocked

Actual provisioning/migration require separate approval and proven production
restore procedures. First live ingestion additionally requires persistent,
immutable RawXmlStore and a reviewed retention policy. Production auth, role
permissions, provider restore, runtime pool sizing and actual network failure
semantics remain unverified. Amendment reconciliation/reprocessing remain out
of scope. Historical pooled hang remains NOT REPRODUCED; root cause UNKNOWN.

## Historical local ACL compatibility revision (V3; not Production authorized)

V2 is retained unchanged as historical evidence. V3 was the prior candidate; the current manifest selects the V4 successor below.
V3 preserves existing PUBLIC public-schema USAGE and revokes only CREATE there;
it does not add table/function/sequence or managed-role grants. Database PUBLIC
revokes remain unchanged. Exact observed neon_superuser database CONNECT/CREATE/TEMPORARY
and sec_preflight_ro database CONNECT are accepted without grant options by the verifier.
Missing PUBLIC public-schema USAGE is refused, never automatically granted.
The preflight role retains direct CONNECT, loses PUBLIC-derived TEMP, and receives no
new identity/history read grants. Bootstrap verification still uses the admin identity.
This changes the accepted artifact and needs fresh operator acceptance and independent
version-bound WRITE approval; historical approvals are invalid. Production has not been contacted.

## V4 successor — explicit temporary SET lifecycle (local only)

V2 and V3 SQL bytes remain unchanged. V4 is a new artifact/checksum and needs
independent operator acceptance and WRITE approval. No Production setting changes.
The operator connects as itself (current_user=session_user). PostgreSQL 18 gives
a non-superuser creator ADMIN-only membership in created roles; that alone is
not schema-owner or default-privilege authority. V4 explicitly grants the operator
SET TRUE, INHERIT FALSE on the migrator, without adding ADMIN TRUE. It creates
sec_app AUTHORIZATION migrator, then SET LOCAL ROLE migrator for sec_app ACLs and
ALTER DEFAULT PRIVILEGES FOR ROLE migrator. SET LOCAL ROLE NONE returns to the
operator for admin-owned identity grants. REVOKE removes the operator-granted
membership before history/COMMIT. Runtime receives no temporary SET/INHERIT grant.
Only PostgreSQL creator ADMIN-only memberships may remain; the verifier rejects
leftover SET/INHERIT, extra members or non-ADMIN creator rows. The operator retains
role-administration capability already provided by creator ADMIN, not automatic
application-object ownership. Future migrations connect directly as migrator and
need no operator membership. Future ownership maintenance requires separately
approved temporary SET membership and cleanup, not ambient privilege escalation.
The raw writer remains independent; no new application table/function/sequence grants.

Run `node scripts/test-sec-bootstrap-operator.mjs` locally with Docker PG18 available.
The harness uses a local superuser only to provision the empty fixture/operator,
closes that pool, then connects directly as non-superuser neondb_owner for all
bootstrap, verification, failure injection and retry operations. Empty
createrole_self_grant is asserted and unchanged. Dedicated migration connections
are also non-superuser. Local trust auth is not proof of Neon TLS/password behavior.
