# env-schema-guard

**Zero-dependency TypeScript environment variable validator with strict type inference, fail-fast startup tables, and built-in `.env` file support.**

[![CI](https://github.com/Hari-Haran-A-07/env-schema-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/Hari-Haran-A-07/env-schema-guard/actions/workflows/ci.yml)
[![Release v1.0.0](https://img.shields.io/badge/release-v1.0.0-blue.svg)](https://github.com/Hari-Haran-A-07/env-schema-guard/releases/tag/v1.0.0)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/Hari-Haran-A-07/env-schema-guard/blob/main/LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7%2B%20strict-3178C6.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)

Stop discovering missing production environment variables one crash at a time. `env-schema-guard` validates every key in a single startup pass, infers exact TypeScript types (`number`, `boolean`, literal unions, `string | undefined`), masks sensitive values, and ships with a zero-dependency `.env` parser and CLI.

![env-schema-guard terminal preview](assets/demo-preview.svg)

---

## Highlights

- **Zero runtime dependencies** — pure TypeScript + Node built-ins (`node:fs`, `node:path`, `node:url`).
- **Strict type inference** — `PORT` becomes `number`, `NODE_ENV` narrows to `"development" | "staging" | "production"`, and `.optional()` adds `| undefined` automatically.
- **Collects every error in one pass** — fail-fast `EnvValidationError` prints an aligned startup table showing missing and invalid keys side by side.
- **Secret redaction by default** — keys matching `KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `CREDENTIAL`, or marked `.sensitive()` are masked as `"***"` in error output.
- **Built-in `.env` parser & CLI** — validate `.env` against `env.schema.json`, `.env.example`, or `--required` directly in local dev or CI.

---

## Installation

```bash
npm install env-schema-guard
```

Or run the CLI directly from a local build / release checkout:

```bash
git clone https://github.com/Hari-Haran-A-07/env-schema-guard.git
cd env-schema-guard
npm ci && npm run build
node ./dist/cli.js --env .env --example .env.example
```

---

## Usage (Library)

Create `src/env.ts` once and import `env` anywhere in your app with full autocomplete:

```ts
import { bool, enumOf, num, port, str, url, validateEnv } from "env-schema-guard";

export const env = validateEnv(
  {
    NODE_ENV: enumOf(["development", "staging", "production"]).default("development"),
    PORT: port().default(3000),
    WORKERS: num({ integer: true, min: 1, max: 32 }).default(2),
    DATABASE_URL: url({ protocols: ["postgres", "postgresql"] }),
    JWT_SECRET: str({ minLength: 32 }).sensitive(),
    ENABLE_METRICS: bool().default(false),
    SENTRY_DSN: url().optional(),
  },
  process.env,
  { envFile: ".env" },
);

// Exact inferred types & IDE autocomplete:
env.PORT; // number
env.NODE_ENV; // "development" | "staging" | "production"
env.ENABLE_METRICS; // boolean
env.SENTRY_DSN; // string | undefined
```

### Fail-Fast Startup Table

When required variables are missing or invalid, `validateEnv()` collects all failures in one pass and throws `EnvValidationError`:

```text
Environment validation failed (4 issues):
+--------------+---------+-----------------+-------------------------------------------------+
| KEY          | STATUS  | RECEIVED        | REASON                                          |
+--------------+---------+-----------------+-------------------------------------------------+
| DATABASE_URL | MISSING | (unset)         | Expected URL (postgres:, postgresql:)           |
| JWT_SECRET   | INVALID | "***" (8 chars) | Expected length >= 32 (got 8)                   |
| PORT         | INVALID | "99999"         | Expected an integer port between 1 and 65535    |
| USE_CACHE    | INVALID | "maybe"         | Expected boolean (true/false/1/0/yes/no/on/off) |
+--------------+---------+-----------------+-------------------------------------------------+
```

Want structured handling instead of throwing? Use `safeValidateEnv(schema, source)`:

```ts
const result = safeValidateEnv(schema, process.env);
if (!result.ok) {
  console.error(result.formattedTable);
  process.exit(1);
}
```

---

## Usage (CLI)

Validate a `.env` file in pre-start scripts or CI pipelines:

```bash
# Parse and verify .env syntax
env-schema-guard --env .env

# Verify every key listed in .env.example is populated
env-schema-guard --env .env --example .env.example

# Validate types against a declarative JSON or JS schema and output JSON
env-schema-guard --env .env --schema env.schema.json --json

# Quick required-key guard without a schema file
env-schema-guard --env .env --required PORT,DATABASE_URL,JWT_SECRET
```

Example `env.schema.json`:

```json
{
  "NODE_ENV": "enum:development|staging|production",
  "PORT": "port:3000",
  "ENABLE_CACHE": "bool:false",
  "DATABASE_URL": { "type": "url", "protocols": ["postgres", "postgresql"] },
  "JWT_SECRET": { "type": "str", "minLength": 32, "sensitive": true },
  "SENTRY_DSN": "url?"
}
```

| Flag | Description |
| :--- | :--- |
| `--env <path>` | `.env` file to parse and validate (repeatable) |
| `--schema <path>` | `.json`, `.js`, or `.mjs` schema file |
| `--example <path>` | Require every key in `.env.example` to be defined and non-empty |
| `--required <A,B,C>` | Comma-separated required environment variable names |
| `--strict-empty` | Fail when any key parsed from `--env` has an empty value |
| `--include-process-env` | Merge `process.env` underneath loaded `--env` files |
| `--json` | Output structured JSON report |
| `--quiet` | Suppress output on success |
| `-h`, `--help` | Show CLI help |
| `-v`, `--version` | Print `env-schema-guard v1.0.0` |

---

## API Reference

| Export | Description |
| :--- | :--- |
| `str(opts?)` | String validator (`minLength`, `maxLength`, `pattern`, `allowEmpty`) |
| `num(opts?)` | Finite number validator (`integer`, `min`, `max`) |
| `bool()` | Boolean parser (`true/1/yes/on`, `false/0/no/off`) |
| `port()` | Integer TCP/UDP port validator (`1`–`65535`) |
| `url(opts?)` | URL validator using built-in `new URL()` (`protocols`) |
| `enumOf([...])` | Narrowed string literal union validator |
| `.default(value)` | Fallback when unset or empty; narrows output to non-optional `T` |
| `.optional()` | Allows unset/empty values; widens output to `T \| undefined` |
| `.describe(text)` | Adds human context to validation error messages |
| `.sensitive()` | Masks raw values in formatted error tables (`"***"`) |
| `validateEnv(schema, source?, opts?)` | Returns frozen typed config or throws `EnvValidationError` |
| `safeValidateEnv(schema, source?, opts?)` | Non-throwing discriminated result `{ ok, data } \| { ok, issues, formattedTable, error }` |
| `parseDotEnv(content)` | Parses `.env` string (quotes, escapes, multiline, `export`, comments) |
| `loadDotEnv(filePath?, opts?)` | Loads `.env` file into `process.env` or custom target |

---

## Releases & Docs

- Latest Release: [v1.0.0 — Initial Public Release](https://github.com/Hari-Haran-A-07/env-schema-guard/releases/tag/v1.0.0)
- CI Workflow: [GitHub Actions (Node 20 & 22)](https://github.com/Hari-Haran-A-07/env-schema-guard/actions/workflows/ci.yml)

---

## Contributing

Contributions, bug reports, and feature ideas are welcome!

```bash
npm ci
npm run typecheck
npm run build
npm test
```

Please open an issue or submit a Pull Request with tests covering your changes.

---

## License

MIT © 2026 [Hari Haran A](https://github.com/Hari-Haran-A-07) — see [LICENSE](LICENSE).
