import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev: Vite on :5173 proxies API calls to the Express server on :3000.
// Prod: `npm run build` writes web/dist, which Express serves.
const api = "http://localhost:3000";
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { port: 5173, proxy: { "/api": api, "/mcp": api, "/health": api } },
});
