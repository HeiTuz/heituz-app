// WP7 (070): discovery pure functions — envelope, versioning, projections.
import test from "node:test";
import assert from "node:assert/strict";
import { buildCatalog } from "../lib/contracts/catalog.js";
import {
  buildToolShow,
  buildToolsList,
  catalogVersion,
  errorEnvelope,
  okEnvelope,
} from "../lib/contracts/discovery.js";

const entries = buildCatalog();
const meta = { catalogVersion: catalogVersion(entries), cliVersion: "test" };

test("envelopes carry the full versioned contract on success and error", () => {
  const ok = okEnvelope({ x: 1 }, meta);
  assert.equal(ok.ok, true);
  assert.equal(ok.schemaVersion, 1);
  assert.equal(ok.cliVersion, "test");
  assert.match(ok.requestId, /^disc_/);
  const bad = errorEnvelope("invalid_input", "bad input", meta);
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "invalid_input");
  assert.equal(bad.error.retryable, false);
  assert.equal(bad.schemaVersion, 1);
});

test("catalogVersion is deterministic and changes with the entry set", () => {
  assert.equal(catalogVersion(entries), catalogVersion([...entries]));
  assert.notEqual(catalogVersion(entries), catalogVersion(entries.slice(0, 3)));
});

test("tool list rows are one-line summaries and show returns the whole contract", () => {
  const rows = buildToolsList(entries);
  assert.equal(rows.length, entries.length);
  for (const row of rows) {
    assert.equal(row.namespace, "imggen2");
    assert.equal(row.availability.state, "callable");
    assert.ok(!row.description.includes("\n"));
    assert.ok(row.description.length <= 140);
  }
  const shown = buildToolShow(entries[0]!);
  assert.equal(shown.id, entries[0]!.id);
  assert.deepEqual(shown.inputSchema, entries[0]!.inputSchema);
});
