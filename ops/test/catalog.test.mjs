import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { resolve } from "node:path";
import { generateSecretValue, getSecretSpec, loadCatalog, validateSecretValue, verifyCatalogSync } from "../secrets/catalog.mjs";

test("実際の Worker と WEB の全キーにカタログが一致する", () => {
  const catalog = loadCatalog();
  assert.equal(catalog.length, 25);
  assert.equal(catalog.filter(s => s.required && s.target === "worker-secret").length, 6);
  assert.equal(catalog.filter(s => s.target === "vault-only").length, 2);
  const sarashina = getSecretSpec("SARASHINA_API_KEY");
  assert.deepEqual([sarashina.target, sarashina.required, sarashina.feature], ["worker-secret", false, "sarashina"]);
  const claude = getSecretSpec("ANTHROPIC_API_KEY");
  assert.deepEqual([claude.target, claude.required, claude.feature], ["worker-secret", false, "anthropic"]);
  const jev = getSecretSpec("TYPESAFE_API_KEY");
  assert.deepEqual([jev.target, jev.required, jev.feature], ["worker-secret", false, "jev"]);
  assert.deepEqual(verifyCatalogSync(resolve(import.meta.dirname, "../..")), []);
});

test("生成・フォーマット・公開鍵の検証", () => {
  for (const name of ["OAUTH_CODE_HMAC_KEY", "SLACK_TOKEN_KEY"]) {
    const spec = getSecretSpec(name);
    const value = generateSecretValue(spec);
    assert.equal(validateSecretValue(spec, value), value);
    assert.notEqual(generateSecretValue(spec), value);
    assert.throws(() => validateSecretValue(spec, "short"));
  }
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  assert.equal(validateSecretValue(getSecretSpec("APNS_PRIVATE_KEY"), pem), pem);
  for (const [name, value] of [["SUPABASE_DB_URL", "https://example.invalid"], ["APNS_PRIVATE_KEY", "invalid"],
    ["VITE_SUPABASE_ANON_KEY", "sb_secret_" + "dummy"], ["OPENAI_API_KEY", "  "], ["SLACK_TOKEN_KEY", "x".repeat(44)]]) {
    assert.throws(() => validateSecretValue(getSecretSpec(name), value));
  }
  assert.throws(() => generateSecretValue(getSecretSpec("OPENAI_API_KEY")));
});
