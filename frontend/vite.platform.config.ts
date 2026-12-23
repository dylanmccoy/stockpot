import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const proxy = {
  "/api": process.env.PLATFORM_API_TARGET || "http://127.0.0.1:8019",
};

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist-platform", rollupOptions: { input: "platform.html" } },
  server: { host: "127.0.0.1", port: 5179, strictPort: true, proxy },
  // The browser suite serves its own bundle here.
  preview: { host: "127.0.0.1", port: 5179, strictPort: true, proxy },
});
