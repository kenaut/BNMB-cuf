import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  // Cloudflare Pages 使用域名根路径部署
  base: "/",
  plugins: [react()],
  test: {
    environment: "node",
  },
});
