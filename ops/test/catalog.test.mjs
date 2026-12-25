import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { resolve } from "node:path";
import { generateSecretValue, getSecretSpec, loadCatalog, validateSecretValue, verifyCatalogSync, workerVars } from "../secrets/catalog.mjs";

test("実際の Worker と WEB の全キーにカタログが一致する", () => {
  const catalog = loadCatalog();
  assert.equal(catalog.length, 31);
  assert.equal(catalog.filter(s => s.required && s.target === "worker-secret").length, 6);
  assert.equal(catalog.filter(s => s.target === "vault-only").length, 1);
  const sarashina = getSecretSpec("SARASHINA_API_KEY");
  assert.match(sarashina.hint, /無理ぽの下書き/);
  assert.deepEqual([sarashina.target, sarashina.required, sarashina.feature], ["worker-secret", false, "sarashina"]);
  const claude = getSecretSpec("ANTHROPIC_API_KEY");
  assert.deepEqual([claude.target, claude.required, claude.feature], ["worker-secret", false, "anthropic"]);
  const jev = getSecretSpec("TYPESAFE_API_KEY");
  assert.match(jev.hint, /無理ぽの判定/);
  assert.deepEqual([jev.target, jev.required, jev.feature], ["worker-secret", false, "jev"]);
  assert.deepEqual(verifyCatalogSync(resolve(import.meta.dirname, "../..")), []);
});

test("生成・フォーマット・公開鍵の検証", () => {
  for (const name of ["OAUTH_CODE_HMAC_KEY", "SLACK_TOKEN_KEY", "CALL_BRAIN_SECRET"]) {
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

test("通話の切り替えは任意の専用鍵と別のエージェントを使い、既定で無効", () => {
  const spec = getSecretSpec("CALL_BRAIN_SECRET");
  assert.deepEqual([spec.target, spec.required, spec.feature], ["worker-secret", false, "call-brain"]);
  const vars = workerVars(resolve(import.meta.dirname, "../../backend/api"));
  assert.equal(Object.hasOwn(vars, spec.name), false);
  assert.equal(vars.CALL_BRAIN_PROVIDER, "openai");
  for (const name of ["ELEVENLABS_SUMMARY_AGENT_ID", "ELEVENLABS_CALL_BRAIN_AGENT_ID", "ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID"]) {
    assert.equal(vars[name], "");
  }
});

test("コネクタごとの鍵は任意で、LINE の公開 ID だけを vars に置く", () => {
  const vars = workerVars(resolve(import.meta.dirname, "../../backend/api"));
  assert.ok(Object.hasOwn(vars, "LINE_BOT_BASIC_ID"));
  assert.throws(() => getSecretSpec("LINE_BOT_BASIC_ID"));
  for (const [feature, names] of Object.entries({
    slack: ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_SIGNING_SECRET"],
    discord: ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_BOT_TOKEN"],
    line: ["LINE_CHANNEL_SECRET", "LINE_CHANNEL_ACCESS_TOKEN"],
    connectors: ["SUPABASE_SERVICE_ROLE_KEY"],
  })) {
    for (const name of names) {
      const spec = getSecretSpec(name);
      assert.deepEqual([spec.target, spec.required, spec.feature], ["worker-secret", false, feature]);
      assert.ok(spec.hint.includes("→"));
      assert.equal(Object.hasOwn(vars, name), false);
    }
  }
});
