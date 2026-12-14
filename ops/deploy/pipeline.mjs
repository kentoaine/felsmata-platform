import { verifyCatalogSync } from "../secrets/catalog.mjs";

export async function deployBackend({ repoRoot, withoutWeb, run }) {
  if (verifyCatalogSync(repoRoot).length) throw new Error("鍵カタログが一致しません。");
  const plan = await run("db:migrate-plan");
  if (plan.pending.length) await run("db:migrate-apply");
  const api = await run("worker:deploy-api");
  const web = withoutWeb ? null : await run("worker:deploy-web", { apiBaseUrl: api.url });
  return { api, web };
}
