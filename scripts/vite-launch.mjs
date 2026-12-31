// 启动 Vite 的小包装。
// 项目根路径含 "#" 时，Vite 会把 "#" 当成 URL fragment，导致 /@vite/client 等内部模块加载失败。
// 这里在系统临时目录建一个指向真实项目的无 "#" 目录联接，并以联接路径为 cwd，
// 配合 --preserve-symlinks / --preserve-symlinks-main 让 Vite 自身的模块路径也不含 "#"。
// 项目目录内不生成任何额外文件；真实根路径不含 "#" 时直接启动 Vite。
import { existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const realRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let cwd = realRoot;
const nodeArgs = [];

if (realRoot.includes("#")) {
  const tag = createHash("sha1").update(realRoot).digest("hex").slice(0, 10);
  const link = join(tmpdir(), `axoncode-vite-${tag}`);
  if (!existsSync(link)) {
    symlinkSync(realRoot, link, "junction");
  }
  cwd = link;
  nodeArgs.push("--preserve-symlinks", "--preserve-symlinks-main");
}

const cli = join(cwd, "node_modules", "vite", "bin", "vite.js");
const child = spawn(process.execPath, [...nodeArgs, cli, ...process.argv.slice(2)], {
  cwd,
  stdio: "inherit",
  env: process.env,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {
      /* ignore */
    }
  });
}
