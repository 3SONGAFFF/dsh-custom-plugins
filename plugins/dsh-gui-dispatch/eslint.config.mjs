import js from '@eslint/js'
import globals from 'globals'

export default [
  js.configs.recommended,
  {
    // Host half + pure core run under Node ESM.
    files: ['lib/**/*.js', 'test/**/*.mjs', 'scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      // P0-5: `a && b ? c : d` silently changes precedence; require grouping.
      'no-mixed-operators': ['error', {
        groups: [
          ['&&', '||', '??'],
          ['==', '!=', '===', '!=='],
          ['+', '-', '*', '/', '%'],
        ],
        allowSamePrecedence: false,
      }],
      'no-cond-assign': ['error', 'except-parens'],
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        caughtErrors: 'all',
        caughtErrorsIgnorePattern: '^_',
      }],
      'no-undef': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'no-throw-literal': 'error',
      'no-implicit-coercion': 'error',
    },
  },
  {
    // Client half is a browser bundle loaded through window.__ModuleLoader__.
    files: ['lib/client.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-mixed-operators': ['error', {
        groups: [
          ['&&', '||', '??'],
          ['==', '!=', '===', '!=='],
          ['+', '-', '*', '/', '%'],
        ],
        allowSamePrecedence: false,
      }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-undef': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'no-throw-literal': 'error',
      'no-implicit-coercion': 'error',
    },
  },
  {
    files: ['lib/**/*.jsx'],
    languageOptions: { ecmaVersion: 2023, parserOptions: { ecmaFeatures: { jsx: true } }, globals: globals.browser },
    // ESLint's core rule does not count JSX references; esbuild still checks imports.
    rules: { 'no-unused-vars': 'off', eqeqeq: ['error', 'always'] },
  },
  { ignores: ['node_modules/**', '**/*.bak*', '.git/**', 'lib/client.bundle.js'] },
]
