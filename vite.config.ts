import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  // Cloudflare Pages 使用域名根路径部署
  base: "/",
  plugins: [react()],
  server: {
    // 本地开发把 /api 转发到 wrangler dev，保持同源以便 Cookie 正常工作
    proxy: {
      "/api": "http://127.0.0.1:8787",
    },
  },
  test: {
    environment: "node",
    // 前端单测只扫描 src；worker 的测试由 Node 原生 test runner 单独运行
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
  },
});
