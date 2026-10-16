# Form 4 local durable retention checkpoint

Opt-in only: no route, environment lookup, default path, SEC request, PostgreSQL
write, or application runtime wiring is added.

`prepareForm4Retention(SecResolvedXmlEnvelope)` validates the official accession
directory and envelope before producing an enriched `RawXmlDocument`.
`retainForm4(store, fetchDocument)` distinguishes transport, validation and storage
failure. CREATED means retained, **not** successful filing ingestion. Inspect
parserStatus and identifiersComplete separately. Malformed XML remains available
as evidence; unknown identifiers stay null. PARTIAL is not promoted to complete.

`FileRawXmlStore` requires an explicit absolute, trusted local directory. A synced
temporary file is published using an atomic no-replace hard link on the same
filesystem. Accession is the unique filename; concurrent adapters cannot replace
it. Identical content is idempotent; different content returns INTEGRITY_CONFLICT.
Conflicting semantic metadata fails closed. Reads verify hash and derived metadata.
Failures return fixed safe errors and do not expose filesystem paths or causes.

The hash basis is exact decoded XML text re-encoded as UTF-8, inherited from the
SEC client. JSON escaping preserves that text including whitespace/newlines. This
does not claim preservation of compressed HTTP wire bytes or arbitrary encodings.
Keep raw decimal lexemes via secPersistenceAmounts, not JS numeric conversion.
periodOfReport is separate from filingDate; it never fills periodEnd/asOfDate.

Tests use the eight frozen official SEC fixtures, validate manifest hashes, read
the retained records in separate Node processes, and reparse the stored XML.
No tests depend on SEC network access. Synthetic edge cases are explicitly tests.

## Limits before the ingestion pilot

- This is local filesystem persistence, not a Production/cloud retention adapter.
  Never use a Netlify Function's ephemeral filesystem for retention.
- Requires hard-link support and trusted exclusive directory administration.
  Not validated on network filesystems. File fsync is used; directory fsync and
  power-loss/host-loss recovery are not established. Disk backups remain necessary.
- Normal failures clean temporary files. Process termination can leave orphan
  temporary files; no automatic sweep/delete is provided.
- Parser-version upgrades need explicit migration/reprocessing: metadata validation
  currently uses the installed parser and deliberately fails closed on drift.
- No atomic transaction spans filesystem retention and PostgreSQL. A retained
  document may exist without an ingestion record; reconciliation is not implemented.
- Existing ingestion defaults and its optional legacy RawXmlStore call are unchanged.
  Enriched retention is a separate explicit boundary, not silently enabled there.
- publicFilingNormalization/identity resolution are not used to invent security
  IDs: exact reparsing preserves filing identity, not verified person attribution.
- No database schema change, migration, credentials or live ingestion authorization.
