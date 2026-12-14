import { execute } from "./process.mjs";

const marker = "felsmata-ops:v1:";
const safeName = /^[\w.-]+$/;

class Vault {
  async status(names) {
    return Promise.all(names.map(async name => ({ name, present: await this.has(name) })));
  }
}

export class KeychainVault extends Vault {
  constructor({ service = process.env.FELSMATA_KEYCHAIN_SERVICE || "com.felsmata.ops-broker", execImpl = execute } = {}) {
    super();
    if (!safeName.test(service)) throw new Error("Keychain サービス名が不正です。");
    this.service = service;
    this.exec = execImpl;
  }
  selectors(name) {
    if (!safeName.test(name)) throw new Error("Keychain の鍵名が不正です。");
    return ["-s", this.service, "-a", name];
  }
  async has(name) {
    const args = this.selectors(name);
    try { await this.exec("security", ["find-generic-password", ...args]); return true; }
    catch (error) {
      if (error.exitCode === 44) return false;
      throw new Error("Keychain の登録状況を確認できません。");
    }
  }
  async get(name) {
    const { stdout } = await this.exec("security", ["find-generic-password", ...this.selectors(name), "-w"]);
    const raw = stdout.replace(/\r?\n$/, "");
    // 印付きの ASCII 表現なら、旧形式の16進文字列とも区別できる。
    if (!raw.startsWith(marker)) return raw;
    return Buffer.from(raw.slice(marker.length), "hex").toString("utf8");
  }
  async set(name, value, { overwrite = true } = {}) {
    const stored = marker + Buffer.from(value).toString("hex");
    const args = ["add-generic-password", ...(overwrite ? ["-U"] : []), ...this.selectors(name), "-X", Buffer.from(stored).toString("hex")];
    try {
      await this.exec("security", ["-i"], { input: args.join(" ") + "\n" });
      if (await this.get(name) === value) return;
    } catch { /* security の診断には入力が含まれうる。 */ }
    throw new Error("Keychain に保存できませんでした。");
  }
  async delete(name) {
    await this.exec("security", ["delete-generic-password", ...this.selectors(name)]);
  }
}

export class MemoryVault extends Vault {
  constructor(values = {}) { super(); this.values = new Map(Object.entries(values)); }
  async has(name) { return this.values.has(name); }
  async get(name) {
    if (!this.values.has(name)) throw new Error(name + " が未登録です。");
    return this.values.get(name);
  }
  async set(name, value, { overwrite = true } = {}) {
    if (!overwrite && this.values.has(name)) throw new Error(name + " は登録済みです。");
    this.values.set(name, value);
  }
  async delete(name) { this.values.delete(name); }
}
