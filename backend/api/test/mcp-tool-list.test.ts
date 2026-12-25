import { expect, it } from "vitest";
import { toolList } from "../src/mcp-tools";

it("接続済みのクライアントが使う先頭9個の道具の順・説明・入力・注釈を保つ", async () => {
  await expect(JSON.stringify(toolList().slice(0, 9), null, 2)).toMatchFileSnapshot("./mcp-tool-list.json");
});
