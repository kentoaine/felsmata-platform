import { readFile } from "node:fs/promises";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { renderHeaders } from "./headers.ts";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "butchingu-headers",
      apply: "build",
      async buildStart() {
        const { publicDir, env } = this.environment.config;
        const template = join(publicDir, "_headers");
        this.addWatchFile(template);
        const source = renderHeaders(await readFile(template, "utf8"), env.VITE_SUPABASE_URL);
        this.emitFile({ type: "asset", fileName: "_headers", source });
      },
    },
  ],
  test: { environment: "jsdom", unstubEnvs: true, unstubGlobals: true },
});
