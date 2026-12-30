import { loadDotEnv } from "./dotenv.js";
import { EnvValidator, FieldParseError } from "./validators.js";

export {
  DotEnvParseError,
  loadDotEnv,
  parseDotEnv,
  parseDotEnvDetailed,
  type DotEnvParseResult,
  type DotEnvParseWarning,
  type LoadDotEnvOptions,
} from "./dotenv.js";
export {
  bool,
  enumOf,
  FieldParseError,
  num,
  port,
  str,
  url,
  type EnvValidator,
  type NumOptions,
  type StrOptions,
  type UrlOptions,
} from "./validators.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyEnvValidator = EnvValidator<any, boolean, boolean>;
export type EnvSchema = Record<string, AnyEnvValidator>;
export type EnvSource = Record<string, string | undefined>;

export type InferField<V> =
  V extends EnvValidator<infer T, infer IsOptional, infer HasDefault>
    ? HasDefault extends true
      ? T
      : IsOptional extends true
        ? T | undefined
        : T
    : never;

export type InferEnv<S extends EnvSchema> = {
  readonly [K in keyof S]: InferField<S[K]>;
};

export interface EnvIssue {
  readonly key: string;
  readonly status: "missing" | "invalid";
  readonly received: string;
  readonly reason: string;
  readonly expected: string;
}

export interface ValidateEnvOptions {
  /** Optional `.env` file path(s) to load before validating when validating against `process.env`. */
  readonly envFile?: string | readonly string[] | undefined;
  /** Whether `.env` values override existing keys on `source`. */
  readonly override?: boolean | undefined;
}

export type SafeValidateResult<S extends EnvSchema> =
  | { readonly ok: true; readonly data: InferEnv<S> }
  | {
      readonly ok: false;
      readonly issues: readonly EnvIssue[];
      readonly formattedTable: string;
      readonly error: EnvValidationError;
    };

const SENSITIVE_KEY_PATTERN = /(key|secret|token|password|passwd|private|credential)/i;

function truncate(text: string, maxLen: number): string {
  return text.length <= maxLen ? text : `${text.slice(0, maxLen - 3)}...`;
}

function formatReceived(raw: string | undefined, key: string, sensitive: boolean): string {
  if (raw === undefined) return "(unset)";
  if (raw.length === 0) return '""';
  if (sensitive || SENSITIVE_KEY_PATTERN.test(key)) {
    return `"***" (${raw.length} chars)`;
  }
  return `"${truncate(raw.replace(/\r?\n/g, "\\n"), 28)}"`;
}

/** Renders a readable ASCII startup error table for missing or invalid environment variables. */
export function formatErrorTable(issues: readonly EnvIssue[]): string {
  const headers = ["KEY", "STATUS", "RECEIVED", "REASON"];
  const rows = issues.map((issue) => [
    issue.key,
    issue.status.toUpperCase(),
    issue.received,
    issue.reason,
  ]);

  const widths = headers.map((header, colIdx) => {
    const rowMax = rows.reduce((max, row) => Math.max(max, (row[colIdx] ?? "").length), 0);
    return Math.max(header.length, rowMax);
  });

  const renderRow = (cols: readonly string[]): string =>
    `| ${cols.map((col, i) => col.padEnd(widths[i] ?? col.length)).join(" | ")} |`;

  const border = `+-${widths.map((w) => "-".repeat(w)).join("-+-")}-+`;
  const lines = [
    `Environment validation failed (${issues.length} issue${issues.length === 1 ? "" : "s"}):`,
    border,
    renderRow(headers),
    border,
    ...rows.map((row) => renderRow(row)),
    border,
  ];
  return lines.join("\n");
}

/** Fail-fast error thrown when one or more environment variables fail validation. */
export class EnvValidationError extends Error {
  readonly issues: readonly EnvIssue[];
  readonly formattedTable: string;

  constructor(issues: readonly EnvIssue[]) {
    const table = formatErrorTable(issues);
    super(table);
    this.name = "EnvValidationError";
    this.issues = issues;
    this.formattedTable = table;
  }
}

/**
 * Validates `source` (defaulting to `process.env`) without throwing, returning either typed data
 * or structured issues plus a formatted startup table.
 */
export function safeValidateEnv<S extends EnvSchema>(
  schema: S,
  source: EnvSource = process.env,
  options: ValidateEnvOptions = {},
): SafeValidateResult<S> {
  const target: EnvSource = options.envFile ? { ...source } : source;
  if (options.envFile) {
    const files = Array.isArray(options.envFile) ? options.envFile : [options.envFile];
    for (const file of files) {
      loadDotEnv(file, { override: options.override ?? false, target });
    }
  }

  const output: Record<string, unknown> = {};
  const issues: EnvIssue[] = [];

  for (const [key, validator] of Object.entries(schema)) {
    const raw = target[key];
    const isEmptyUnallowed = raw !== undefined && raw.trim().length === 0 && !validator.allowEmpty;

    if (raw === undefined || isEmptyUnallowed) {
      if (validator.hasDefault) {
        output[key] = validator.defaultValue;
        continue;
      }
      if (validator.isOptional) {
        output[key] = undefined;
        continue;
      }
      issues.push({
        key,
        status: "missing",
        received: formatReceived(raw, key, validator.isSensitive),
        reason: validator.description
          ? `Expected ${validator.expected} (${validator.description})`
          : `Expected ${validator.expected}`,
        expected: validator.expected,
      });
      continue;
    }

    try {
      output[key] = validator.parse(raw);
    } catch (err) {
      const reason = err instanceof FieldParseError || err instanceof Error ? err.message : String(err);
      issues.push({
        key,
        status: "invalid",
        received: formatReceived(raw, key, validator.isSensitive),
        reason,
        expected: validator.expected,
      });
    }
  }

  if (issues.length > 0) {
    const error = new EnvValidationError(issues);
    return {
      ok: false,
      issues,
      formattedTable: error.formattedTable,
      error,
    };
  }

  return {
    ok: true,
    data: Object.freeze(output) as InferEnv<S>,
  };
}

/**
 * Validates `source` (defaulting to `process.env`) against `schema`, returning a deeply inferred
 * frozen object or throwing `EnvValidationError` with a formatted table of all issues.
 */
export function validateEnv<S extends EnvSchema>(
  schema: S,
  source: EnvSource = process.env,
  options: ValidateEnvOptions = {},
): InferEnv<S> {
  const result = safeValidateEnv(schema, source, options);
  if (!result.ok) {
    throw result.error;
  }
  return result.data;
}
