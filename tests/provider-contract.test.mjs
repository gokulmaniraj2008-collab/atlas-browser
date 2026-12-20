import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const schema = JSON.parse(await readFile(new URL("../contracts/browser-provider.v1.schema.json", import.meta.url), "utf8"));

test("provider contract schema declares versioned browser operations", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  const request = schema.oneOf.find((variant) => variant.properties?.operation);
  assert.ok(request, "request envelope schema is present");
  assert.equal(request.properties.version.const, "1");
  assert.deepEqual(request.properties.operation.enum, [
    "capabilities", "session.create", "session.close", "tabs.list",
    "page.navigate", "page.observe", "action.execute",
  ]);
  assert.ok(request.required.includes("requestId"));
  assert.ok(request.required.includes("operation"));
});

test("provider contract schema defines explicit success and error envelopes", () => {
  const response = schema.oneOf.find((variant) => variant.properties?.ok);
  assert.ok(response, "response envelope schema is present");
  assert.ok(response.required.includes("requestId"));
  assert.ok(response.required.includes("ok"));
  assert.equal(response.properties.verified.type, "boolean");
  assert.deepEqual(response.properties.error.required, ["code", "message", "retryable"]);
});
