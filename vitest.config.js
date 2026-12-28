import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "app/**/__tests__/**/*.test.{js,jsx,ts,tsx}",
      "extensions/**/__tests__/**/*.test.{js,ts}",
    ],
    clearMocks: true,
    restoreMocks: true,
  },
});
