import { expect, it } from "vitest";
import { toolList } from "../../src/mcp/mcp-tools";

it("接続済みのクライアントが使う道具の順・説明・入力・注釈を保つ", async () => {
  await expect(JSON.stringify(toolList(), null, 2)).toMatchFileSnapshot("./mcp-tool-list.json");
});
