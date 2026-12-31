import { existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const realRoot = dirname(fileURLToPath(import.meta.url));

// Vite 在含 "#" 的项目路径下会把 "#" 当成 URL fragment，破坏模块与 worker 解析。
// 这里在系统临时目录建一个无 "#" 的目录联接（junction）指向真实项目，并把它设为 Vite root；
// 开发时 scripts/vite-launch.mjs 也会以该联接路径启动 Vite 本身。
// 产物仍写回真实项目的 dist（junction/dist 即真实 dist），项目目录内不生成额外文件。
function resolveViteRoot(): string {
  if (!realRoot.includes("#")) return realRoot;
  try {
    const tag = createHash("sha1").update(realRoot).digest("hex").slice(0, 10);
    const link = join(tmpdir(), `axoncode-vite-${tag}`);
    if (!existsSync(link)) {
      symlinkSync(realRoot, link, "junction");
    }
    return link;
  } catch {
    return realRoot;
  }
}

export default defineConfig({
  root: resolveViteRoot(),
  resolve: {
    preserveSymlinks: true,
  },
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    watch: {
      ignored: ["**/src-tauri/**", "**/docs/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "chrome105",
    minify: false,
    sourcemap: false,
    chunkSizeWarningLimit: 6000,
  },
  worker: {
    format: "es",
  },
});
