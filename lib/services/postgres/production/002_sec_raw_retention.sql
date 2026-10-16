-- Production SEC raw retention v1. Immutable; execute only through the reviewed manifest.
-- Execute in a controlled schema/search_path as its migration owner.
CREATE TABLE sec_raw_documents (
  accession_number text PRIMARY KEY CHECK (accession_number ~ '^[0-9]{10}-[0-9]{2}-[0-9]{6}$'),
  raw_xml text NOT NULL,
  raw_xml_hash text NOT NULL CHECK (raw_xml_hash ~ '^[a-f0-9]{64}$'),
  content_length_bytes integer NOT NULL CHECK (content_length_bytes BETWEEN 0 AND 2097152),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  retained_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (accession_number, raw_xml_hash),
  CHECK (octet_length(convert_to(raw_xml,'UTF8')) = content_length_bytes),
  CHECK (encode(sha256(convert_to(raw_xml,'UTF8')),'hex') = raw_xml_hash)
);
-- Immutable even if UPDATE/DELETE is accidentally granted to a non-owner.
CREATE FUNCTION refuse_sec_raw_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Raw SEC evidence is immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER sec_raw_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON sec_raw_documents
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_sec_raw_mutation();

CREATE TABLE sec_raw_processing (
  accession_number text NOT NULL,
  raw_xml_hash text NOT NULL,
  parser_version text NOT NULL CHECK (length(parser_version) BETWEEN 1 AND 120),
  normalization_version text NOT NULL CHECK (length(normalization_version) BETWEEN 1 AND 120),
  projection_schema_version text NOT NULL CHECK (length(projection_schema_version) BETWEEN 1 AND 120),
  state text NOT NULL CHECK (state IN ('fetched','raw_retained','parsed','normalized','persisted','partial','failed')),
  steps jsonb NOT NULL,
  failures jsonb NOT NULL DEFAULT '[]'::jsonb,
  failure_code text CHECK (failure_code IN ('PARSER_FAILED','IDENTIFIERS_MISSING','NORMALIZATION_FAILED','PROJECTION_WRITE_FAILED')),
  projection jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (accession_number, parser_version, normalization_version, projection_schema_version),
  FOREIGN KEY (accession_number,raw_xml_hash) REFERENCES sec_raw_documents(accession_number,raw_xml_hash),
  CHECK ((state IN ('persisted','partial')) = (projection IS NOT NULL)),
  CHECK ((state = 'failed') = (failure_code IS NOT NULL))
);
CREATE INDEX sec_raw_reconciliation_state ON sec_raw_processing(state,updated_at);

CREATE TABLE sec_raw_projection_transactions (
  accession_number text NOT NULL,
  parser_version text NOT NULL,
  normalization_version text NOT NULL,
  projection_schema_version text NOT NULL,
  row_ordinal integer NOT NULL CHECK (row_ordinal > 0),
  transaction_identity text NOT NULL,
  shares numeric CHECK (shares IS NULL OR shares >= 0),
  price numeric CHECK (price IS NULL OR price >= 0),
  ownership_after numeric CHECK (ownership_after IS NULL OR ownership_after >= 0),
  row_data jsonb NOT NULL,
  PRIMARY KEY (accession_number,parser_version,normalization_version,projection_schema_version,row_ordinal),
  UNIQUE (accession_number,parser_version,normalization_version,projection_schema_version,transaction_identity),
  FOREIGN KEY (accession_number,parser_version,normalization_version,projection_schema_version)
    REFERENCES sec_raw_processing(accession_number,parser_version,normalization_version,projection_schema_version),
  CHECK (transaction_identity = 'sec:' || accession_number || ':non_derivative:' || row_ordinal::text)
);
-- No role names or automatic grants: provisioning explicitly assigns
-- raw SELECT/INSERT; processing SELECT/INSERT/UPDATE; projection SELECT/INSERT.
-- Neither PUBLIC nor raw writer gets raw UPDATE/DELETE/TRUNCATE or schema CREATE.
