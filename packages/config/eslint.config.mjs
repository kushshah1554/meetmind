import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Shared ESLint flat config for every TypeScript package. */
export default [
  { ignores: ['dist/**', '.next/**', 'node_modules/**', 'next-env.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
];
