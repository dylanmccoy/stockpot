import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";

const proxy = {
  "/api": process.env.PLATFORM_API_TARGET || "http://127.0.0.1:8019",
};

/** Puts the sheets beside the components in a layer below the parts (parts/theme.css). */
const sharedSheets: Plugin = {
  name: "shared-sheets",
  enforce: "pre",
  transform: (code, id) =>
    /\/src\/platform\/[^/]+\.css$/.test(id)
      ? { code: `@layer shared {\n${code}\n}`, map: null }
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

/** What the server does too (platform_app/main.py): every page is `platform.html`. */
const sendApp: Connect.NextHandleFunction = (req, _, next) => {
  const path = req.url?.split("?")[0] ?? "";
  if (
    req.method === "GET" &&
    // A page is opened. The files of the app are asked for as anything.
    req.headers.accept?.includes("text/html") &&
    !/^\/(?:api|assets)(?:\/|$)|^\/parts\.html$/.test(path)
  )
    req.url = "/platform.html";
  next();
};
const pages: Plugin = {
  name: "pages",
  configureServer: ({ middlewares }) => void middlewares.use(sendApp),
  configurePreviewServer: ({ middlewares }) => void middlewares.use(sendApp),
};

export default defineConfig(({ mode }) => ({
  // By default Vite answers every address with index.html. Here `pages` does it, with platform.html.
  appType: "mpa",
  plugins: [pages, sharedSheets, tailwindcss(), react(), fontLicence],
  // The browser suite makes its bundle small. A page that hangs there still names its functions.
  // `jsxDev` would add the path of its file to each element. React 19 checks the same without it.
  esbuild: mode === "production" ? {} : { keepNames: true, jsxDev: false },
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
