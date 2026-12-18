import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist-platform", rollupOptions: { input: "platform.html" } },
  server: {
    host: "127.0.0.1",
    port: 5179,
    strictPort: true,
    proxy: {
      "/api": process.env.PLATFORM_API_TARGET || "http://127.0.0.1:8019",
    },
  },
});
