import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "/lab-relay/",
  plugins: [react()],
  build: { outDir: "dist", sourcemap: false },
});
