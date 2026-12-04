import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'shared',
          root: './shared',
          include: ['src/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'server',
          root: './server',
          include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
          environment: 'node',
          // Each test file gets its own temp data dir; SQLCipher and Argon2 are CPU heavy.
          pool: 'forks',
          testTimeout: 20000,
        },
      },
      './web/vite.config.ts',
    ],
  },
});
