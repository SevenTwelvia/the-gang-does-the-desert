import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'design/**',
      'coverage/**',
      'test-results/**',
      'playwright-report/**',
      '.data/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': 'off',
    },
  },
  {
    files: ['server/**/*.{ts,mjs}', 'e2e/**/*.ts', '*.{js,ts,mjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['web/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // The app uses the zod-free entry point, so zod (server-side validation) stays out of
      // the download.
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: '@dg/shared', message: "Import from '@dg/shared/client' instead." }],
          patterns: [{ group: ['zod', 'zod/*'], message: 'Use the checks in @dg/shared/client.' }],
        },
      ],
    },
  },
  {
    files: ['web/src/sw.ts'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    // Tiny classic scripts served as-is (the theme is applied before the app loads).
    files: ['web/public/**/*.js'],
    languageOptions: { globals: globals.browser, sourceType: 'script' },
  },
  {
    files: ['web/scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
);
