import { defineConfig } from "vitest/config";

// a GitHub runner can be half as fast from one run to the next, with four browsers open at once
export default defineConfig({ test: { testTimeout: process.env.CI ? 120000 : 60000, hookTimeout: 30000, maxConcurrency: 4 } });
