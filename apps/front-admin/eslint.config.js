import globals from 'globals'
import js from '@eslint/js'
import pluginQuery from '@tanstack/eslint-plugin-query'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'
import stgPlugin from '../../scripts/lint-stg-plugin.mjs'

export default defineConfig(
  { ignores: ['dist', 'src/routeTree.gen.ts'] },
  {
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      ...pluginQuery.configs['flat/recommended'],
    ],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      stg: stgPlugin,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'stg/no-comments': 'error',
      'stg/no-direct-security-headers': 'error',
      'stg/no-duplicate-shared-helpers': 'error',
      'stg/no-error-message-sniffing': 'error',
      'max-lines': [
        'error',
        { max: 550, skipBlankLines: false, skipComments: false },
      ],
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      'no-console': 'error',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'all',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
          fixStyle: 'inline-type-imports',
          disallowTypeAnnotations: false,
        },
      ],
      'no-duplicate-imports': 'error',
    },
  },
  {
    files: ['**/__test__/**/*.{ts,tsx}', '**/*.test.{ts,tsx}'],
    rules: {
      'max-lines': [
        'error',
        { max: 800, skipBlankLines: false, skipComments: false },
      ],
    },
  },
  {
    files: ['src/context/*.tsx'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
  {
    files: ['src/tanstack-table.d.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
    },
  }
)
