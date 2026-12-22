export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 同じ元からは同じ ID を作る。送り直しで行を増やさず、前に保存した行を引ける。番号は0〜15。 */
export async function derivedIds(seed: string): Promise<(index: number) => string> {
  const hex = await sha256Hex(seed);
  const prefix = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 31)}`;
  return index => prefix + index.toString(16);
}
