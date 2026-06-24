/* eslint-env node */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  env: { node: true, es2022: true },
  ignorePatterns: ['dist/', 'node_modules/'],
  rules: {
    '@typescript-eslint/no-non-null-assertion': 'off',
    '@typescript-eslint/explicit-function-return-type': [
      'error',
      { allowExpressions: true },
    ],
  },
  overrides: [
    {
      // The behavior-only firewall: the trace path and the shared engine must
      // never reach the oracle, the metrics, or any ground truth. This is what
      // makes the trace path structurally unable to compute accuracy.
      files: [
        'src/trace/**/*.ts',
        'src/engine/**/*.ts',
        'src/gate/**/*.ts',
        'src/dsa_peas/**/*.ts',
      ],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: ['**/oracle/**', '**/study/**'],
                message:
                  'The trace path and engine must not import the oracle/study (no ground truth on real traces — behavior only).',
              },
            ],
          },
        ],
      },
    },
  ],
};
