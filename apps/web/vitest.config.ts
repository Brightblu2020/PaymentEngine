import { defineConfig } from 'vitest/config';

/** Web unit tests (Step 7c): theme logic, token contrast, no hardcoded colours. No browser and no database. */
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
