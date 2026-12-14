const mask = "[REDACTED]";
const privateKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const tokens = /(?:sk-|sbp_|sb_secret_)[A-Za-z0-9._-]+|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

export function secretVariants(secretValues) {
  const variants = new Set();
  for (const raw of secretValues.filter(Boolean)) {
    const parts = [raw, raw.trim()];
    if (raw.includes("PRIVATE KEY-----")) parts.push(...raw.split(/\r?\n/).filter(line => line && !line.startsWith("-----")));
    if (/^postgres(?:ql)?:\/\//i.test(raw)) {
      const password = URL.parse(raw)?.password;
      if (password) {
        parts.push(password);
        try { parts.push(decodeURIComponent(password)); } catch { /* URL に不正な % があっても元の値を保護する。 */ }
      }
    }
    for (const value of parts.filter(Boolean)) {
      for (const variant of [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), Buffer.from(value).toString("base64")]) variants.add(variant);
    }
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

export function createRedactor(secretValues = []) {
  const ordered = secretVariants(secretValues);
  return input => {
    let result = String(input);
    for (const value of ordered) result = result.replaceAll(value, mask);
    return result.replace(privateKey, mask).replace(tokens, mask)
      .replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+@/gi, "$1" + mask + "@");
  };
}

export function maskFields(object, redact) {
  return JSON.parse(JSON.stringify(object, (_, value) => typeof value === "string" ? redact(value) : value));
}
