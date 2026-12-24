import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";
import base from "../../vite.config.ts";

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default mergeConfig(base, {
  root: file("../.."),
  resolve: {
    alias: [{ find: /^.*\/lib\/clerk\.ts$/, replacement: file("./clerk.tsx") }],
  },
});
