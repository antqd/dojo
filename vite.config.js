import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/ and https://tailwindcss.com/docs/guides/vite
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        public: fileURLToPath(new URL("./index.html", import.meta.url)),
        admin: fileURLToPath(new URL("./admin/index.html", import.meta.url)),
        clienti: fileURLToPath(new URL("./clienti/index.html", import.meta.url)),
        business: fileURLToPath(new URL("./business/index.html", import.meta.url)),
      },
    },
  },
  server: {
    proxy: {
      "/api": "http://localhost:3001",
    },
  },
});
