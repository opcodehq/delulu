import { createServer } from "../dist/server.js";

// Load the shipped Node entry point without a TypeScript loader or API calls.
const server = createServer("https://api.example.test", "build-check");
await server.close();
