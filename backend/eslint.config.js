// ESLint flat config (backend/) — TypeScript recommended rules for the Express API + worker.
// Scaffold: project-specific rules are added as real code lands (AGENTS.md §7).
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: globals.node,
    },
  },
);
