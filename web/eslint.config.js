// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // This flags the ordinary "fetch in an effect, setState from the
      // resolved promise" pattern used throughout src/pages (load data on
      // mount, render it) -- which is exactly the "subscribe to an
      // external system, setState in its callback" shape the rule's own
      // docs recommend, not the unconditional-synchronous-setState
      // anti-pattern it's meant to catch. It also fires on auth.tsx's
      // one-time hydration from localStorage on mount, a standard and
      // harmless use of the same shape. Turned off rather than
      // restructuring every data-loading page around a stricter reading
      // of an experimental rule.
      'react-hooks/set-state-in-effect': 'off',
      'react-refresh/only-export-components': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
);
