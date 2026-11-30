/**
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

const js = require('@eslint/js')
const globals = require('globals')
const jest = require('eslint-plugin-jest')
const react = require('eslint-plugin-react')

module.exports = [
  {
    ignores: ['node_modules/**', 'build/**', 'dist/**', 'coverage/**', '.parcel-cache/**', 'web-src/src/exc-runtime.js']
  },
  js.configs.recommended,
  jest.configs['flat/recommended'],
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.es2021, ...globals.node }
    }
  },
  {
    ...react.configs.flat.recommended,
    files: ['web-src/**/*.js', 'test/ui/**/*.js'],
    languageOptions: {
      ...react.configs.flat.recommended.languageOptions,
      sourceType: 'module',
      globals: globals.browser
    },
    settings: { react: { version: 'detect' } },
    rules: {
      ...react.configs.flat.recommended.rules,
      'react/prop-types': 'off'
    }
  }
]
