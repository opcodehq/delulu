import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Browser tests keep their database apart from your local one.
const statePath = process.env.PIPELINE_STATE;

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    cloudflare({ persistState: statePath ? { path: statePath } : true }),
  ],
  resolve: { dedupe: ["react", "react-dom"] },
  server: { port: 3010 },
  preview: { port: 3010 },
});
