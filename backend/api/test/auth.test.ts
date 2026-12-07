import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { verifySupabaseJwt } from "../src/auth";

const supabaseUrl = "https://example.supabase.co";
const userId = "0b6f6a52-2a3e-4d5c-9f1a-7c1d2e3f4a5b";

async function setup() {
  const pair = await generateKeyPair("ES256");
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" }] });
  const sign = (claims: Record<string, unknown>, issuer = `${supabaseUrl}/auth/v1`) =>
    new SignJWT({ role: "authenticated", ...claims })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setSubject(userId).setIssuer(issuer).setAudience("authenticated").setExpirationTime("5m")
      .sign(pair.privateKey);
  return { keys, sign };
}

describe("verifySupabaseJwt", () => {
  it("本人のトークンから利用者 ID を取り出す", async () => {
    const { keys, sign } = await setup();
    const user = await verifySupabaseJwt(await sign({}), { supabaseUrl, keys });
    expect(user.userId).toBe(userId);
  });

  it("別の発行元、匿名、役割違いのトークンを通さない", async () => {
    const { keys, sign } = await setup();
    await expect(verifySupabaseJwt(await sign({}, "https://other.example/auth/v1"), { supabaseUrl, keys })).rejects.toMatchObject({ status: 401 });
    await expect(verifySupabaseJwt(await sign({ is_anonymous: true }), { supabaseUrl, keys })).rejects.toMatchObject({ status: 403 });
    await expect(verifySupabaseJwt(await sign({ role: "anon" }), { supabaseUrl, keys })).rejects.toMatchObject({ status: 401 });
    await expect(verifySupabaseJwt("not-a-token", { supabaseUrl, keys })).rejects.toMatchObject({ status: 401 });
  });
});
