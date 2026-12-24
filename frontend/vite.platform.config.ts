import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const proxy = {
  "/api": process.env.PLATFORM_API_TARGET || "http://127.0.0.1:8019",
};

/** Puts the sheets of the old screens in a layer below the parts (parts/theme.css). U18 ends it. */
const oldSheets: Plugin = {
  name: "old-sheets",
  enforce: "pre",
  transform: (code, id) =>
    /\/src\/platform\/[^/]+\.css$/.test(id)
      ? { code: `@layer old {\n${code}\n}`, map: null }
      : undefined,
};

/** The font's licence has to travel with it. */
const fontLicence: Plugin = {
  name: "font-licence",
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "assets/BricolageGrotesque-OFL.txt",
      source: readFileSync("src/platform/parts/font/OFL.txt"),
    });
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [oldSheets, tailwindcss(), react(), fontLicence],
  build: {
    outDir: "dist-platform",
    rollupOptions: {
      // The page of parts is for building and testing, so the household's app does not have it.
      input:
        mode === "production"
          ? ["platform.html"]
          : ["platform.html", "parts.html"],
    },
  },
  server: { host: "127.0.0.1", port: 5179, strictPort: true, proxy },
  // The browser suite serves its own bundle here.
  preview: { host: "127.0.0.1", port: 5179, strictPort: true, proxy },
}));
