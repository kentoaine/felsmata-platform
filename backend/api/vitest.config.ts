import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": new URL("./test/shims/cloudflare-workers.ts", import.meta.url).pathname,
    },
  },
  test: { environment: "node" },
});
