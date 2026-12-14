import { chmod, mkdir, open } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export async function appendAudit(event, redactor, dir = process.env.FELSMATA_OPS_LOG_DIR || join(homedir(), ".local/state/felsmata-ops")) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const file = await open(join(dir, "audit.jsonl"), constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    await file.chmod(0o600);
    const line = JSON.stringify({ timestamp: new Date().toISOString(), ...event },
      (_, value) => typeof value === "string" ? redactor(value) : value);
    await file.writeFile(line + "\n");
  } finally { await file.close(); }
}
