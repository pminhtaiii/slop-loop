import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// A catch that only rethrows the caught error adds a frame and no information.
const noUselessCatch = { 'no-useless-catch': 'error' };

const nodeJavaScript = ['scripts/**/*.mjs', 'tests/agents/**/*.mjs', 'tests/ci/**/*.mjs'];

const privateStateImports = {
  regex: '(?:^|/)adapters/state-port-v02-[^/]+$',
  message: 'Use the public state port or state operations; record storage is adapter-private.',
};

const testSupportImports = {
  regex: '(?:^|/)tests/runtime/(?:support|fixtures)(?:/|$)|(?:^|/)state-port-test-support(?:\\.[^/]+)?$',
  message: 'Production code cannot import runtime test support or state seeding.',
};

const privateStateSyntaxRestrictions = [
  {
    selector: 'ImportExpression[source.type="Literal"][source.value=/(?:^|\\/)adapters\\/state-port-v02-[^/]+$/]',
    message: 'Use the public state port or state operations; record storage is adapter-private.',
  },
];

const productionSyntaxRestrictions = [
  {
    selector: 'ImportExpression[source.type="Literal"][source.value=/(?:^|\\/)tests\\/runtime\\/(?:support|fixtures)(?:\\/|$)|(?:^|\\/)state-port-test-support(?:\\.[^/]+)?$/]',
    message: 'Production code cannot dynamically import runtime test support.',
  },
  {
    selector: 'Property[parent.type="ObjectPattern"][key.name="v02Calls"]',
    message: 'Production code cannot inspect mock-private call history.',
  },
  {
    selector: 'Property[parent.type="ObjectPattern"][computed=true][key.type="Literal"][key.value="v02Calls"]',
    message: 'Production code cannot inspect mock-private call history.',
  },
];

const trustedClaimStatusOnly = [
  {
    selector: 'Property[parent.type="ObjectExpression"][computed=false][key.name="currentClaimStatus"], Property[parent.type="ObjectExpression"][key.type="Literal"][key.value="currentClaimStatus"]',
    message: 'Build claim validation context through the trusted-context owner.',
  },
];

export default tseslint.config(
  {
    // `.claude/` is local-only checkout state whose worktrees each carry their own tsconfig;
    // linting it makes the parser fail on every file with "multiple candidate TSConfigRootDirs".
    ignores: ['dist/**', 'node_modules/**', '.agent-work/**', 'coverage/**', '.claude/**', '.scratch/**'],
  },
  {
    ...js.configs.recommended,
    files: nodeJavaScript,
    languageOptions: {
      ...js.configs.recommended.languageOptions,
      globals: globals.nodeBuiltin,
    },
    rules: {
      ...js.configs.recommended.rules,
      ...noUselessCatch,
      'no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
          varsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [tseslint.configs.eslintRecommended, ...tseslint.configs.strict, ...tseslint.configs.stylistic],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports', fixStyle: 'separate-type-imports' }],
      'prefer-const': 'error',
      ...noUselessCatch,
    },
  },
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx,mts,cts}'],
    ignores: ['src/persistence/adapters/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [privateStateImports] }],
      'no-restricted-syntax': ['error', ...privateStateSyntaxRestrictions],
    },
  },
  {
    files: ['src/**/*.{js,mjs,cjs,ts,tsx,mts,cts}'],
    rules: {
      'no-restricted-syntax': ['error', ...productionSyntaxRestrictions, ...privateStateSyntaxRestrictions],
      'no-restricted-properties': [
        'error',
        { property: 'transitionContexts', message: 'Production code must use the public StatePort API.' },
        { property: 'v02Calls', message: 'Production code cannot inspect mock-private call history.' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [privateStateImports, testSupportImports],
        },
      ],
    },
  },
  {
    files: ['src/persistence/adapters/**/*.{js,mjs,cjs,ts,tsx,mts,cts}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [testSupportImports] }],
      'no-restricted-syntax': ['error', ...productionSyntaxRestrictions],
    },
  },
  {
    files: [
      'src/persistence/adapters/state-port-v02-claims.ts',
      'src/persistence/adapters/state-port-v02-reconcile-context.ts',
      'src/persistence/adapters/state-port-v02-outcome-replay.ts',
      'src/persistence/adapters/state-port-v02-patch-recovery.ts',
      'src/persistence/adapters/state-port-v02-operation-lookup.ts',
      'src/persistence/adapters/workspace-recovery-eligibility.ts',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...productionSyntaxRestrictions, ...trustedClaimStatusOnly],
    },
  },
  {
    files: ['tests/runtime/support/uc03/memory-state.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...privateStateSyntaxRestrictions, ...trustedClaimStatusOnly],
    },
  },
);
