// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // This codebase deliberately types a lot of raw mysql2 query results
      // as `any` (see pool.ts / the route handlers) -- mysql2 doesn't give
      // generic row types without a hand-written interface per query, and
      // writing one for every ad-hoc SELECT in this size of app isn't worth
      // it. `no-explicit-any` would just fight that choice everywhere.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
);
