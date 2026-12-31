'use strict';

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: ['node_modules/**', 'data/**', 'assets/**', 'dist/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // Allow the repo-wide convention of `_`-prefixed intentionally unused
      // catch parameters / destructured names, while still flagging all other
      // unused variables and function parameters.
      'no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      // Security-sensitive rules on top of eslint:recommended.
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',
      'no-unsafe-optional-chaining': 'error',
      // Keep catches meaningful: empty catch blocks must say why they are safe.
      'no-empty': ['error', { allowEmptyCatch: false }],
    },
  },
  // The web dashboard's front end runs in the browser.
  {
    files: ['web/app.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
];

