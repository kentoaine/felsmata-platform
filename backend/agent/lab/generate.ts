import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scenes } from "./scenes";
import { generateScene, readToolIds } from "./simulation";

const [directory, mapping, ...extra] = process.argv.slice(2).filter(value => value !== "--");
if (!directory || extra.length) throw new Error("出力先の新しいディレクトリと、必要なら道具の ID の JSON ファイルを指定してください。");
const ids = mapping ? readToolIds(await readFile(mapping, "utf8")) : undefined;
await mkdir(directory);
for (const scene of scenes) {
  const { example, simulation } = await generateScene(scene, ids);
  const write = (suffix: string, data: unknown) => writeFile(join(directory, scene.id + suffix), JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  await write(".json", example);
  await write(".simulation.json", simulation);
}
