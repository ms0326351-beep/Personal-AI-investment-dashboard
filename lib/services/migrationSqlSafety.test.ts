import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { migrationStatementHeads,validateMigrationSql } from './postgres/migrationSqlSafety';
import { loadProductionMigrations,verifyProductionArtifact } from './postgres/productionManifest';

for(const sql of [
  "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM 1; END; $$;",
  "CREATE FUNCTION f() RETURNS void AS $body$ BEGIN RAISE EXCEPTION 'x;'; END; $body$ LANGUAGE plpgsql;",
  "-- BEGIN;\n/* outer /* COMMIT; */ ROLLBACK; */ CREATE TABLE t(id int);",
  "SELECT 'COMMIT; it''s text', E'escaped\\\'quote; BEGIN', \"semi;colon\";",
  "DO $x$ BEGIN PERFORM '$other$; COMMIT;'; END $x$; SELECT 1;",
])test('SQL guard permits quoted body/comment: '+sql.slice(0,45),()=>assert.doesNotThrow(()=>validateMigrationSql(sql)));

for(const sql of [
  'BEGIN; CREATE TABLE t(id int); COMMIT;', 'SELECT 1; COMMIT;', '/*safe*/ ROLLBACK;',
  'START TRANSACTION;', 'END;', 'ABORT;', 'SAVEPOINT x;', 'RELEASE SAVEPOINT x;',
  "PREPARE TRANSACTION 'x';", "COMMIT PREPARED 'x';", 'SELECT 1; /* nested /*x*/ */ BEGIN;',
  'SET TRANSACTION READ WRITE;', "SET standard_conforming_strings=off;", 'SET "standard_conforming_strings"=off;',
  'RESET ALL;', 'RESET standard_conforming_strings;',
  "CREATE FUNCTION f() RETURNS void AS $body$ BEGIN END; $$ LANGUAGE plpgsql;",
  "SELECT 'unclosed; COMMIT;", 'SELECT "unclosed', '/* unclosed', 'SELECT (1;', 'SELECT 1);',
  '\\i other.sql', '-- comments only', '',
])test('SQL guard fails closed: '+sql.slice(0,55),()=>assert.throws(()=>validateMigrationSql(sql)));

test('formal 002 is additive at statement boundaries, including trigger events',async()=>{
  const {entries,migrations}=await loadProductionMigrations();
  assert.deepEqual(entries.map(e=>e.version),[1,2]);assert.deepEqual(entries[1].dependencies,[entries[0].id]);
  for(const [i,m]of migrations.entries()){verifyProductionArtifact(entries[i],m.sql);validateMigrationSql(m.sql);}
  const heads=migrationStatementHeads(migrations[1].sql);
  assert.ok(heads.every(h=>h[0]==='CREATE'));assert.equal(heads.filter(h=>h[1]==='TABLE').length,3);
  assert.equal(heads.filter(h=>h[1]==='FUNCTION').length,1);assert.equal(heads.filter(h=>h[1]==='TRIGGER').length,1);
  const local=await readFile(new URL('./postgres/migrations/002_sec_raw_retention.sql',import.meta.url),'utf8');
  assert.equal(migrations[1].sql,local.replace('-- Additive candidate migration. Not enrolled in the Production manifest yet.',
    '-- Production SEC raw retention v1. Immutable; execute only through the reviewed manifest.'));
  assert.throws(()=>verifyProductionArtifact(entries[1],migrations[1].sql+' '));
});
