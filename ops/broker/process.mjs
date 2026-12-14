import { spawn } from "node:child_process";

// 親の認証情報や NODE_OPTIONS を子プロセスに継承しない。
export function execute(command, args, { cwd, env = {}, input = "" } = {}) {
  const base = { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: "C", CI: "1" };
  if (process.env.GH_CONFIG_DIR && command === "gh") base.GH_CONFIG_DIR = process.env.GH_CONFIG_DIR;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...base, ...env }, stdio: "pipe" });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", part => { stdout += part; });
    child.stderr.setEncoding("utf8").on("data", part => { stderr += part; });
    child.on("error", reject);
    child.stdin.on("error", error => { if (error.code !== "EPIPE") reject(error); });
    child.on("close", code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(command + " が失敗しました。" + stderr), { exitCode: code ?? 1 }));
    });
    child.stdin.end(input);
  });
}
