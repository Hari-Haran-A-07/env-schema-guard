#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  bool,
  DotEnvParseError,
  enumOf,
  num,
  parseDotEnvDetailed,
  port,
  safeValidateEnv,
  str,
  url,
  type AnyEnvValidator,
  type EnvSchema,
  type EnvSource,
} from "./index.js";

const VERSION = "1.0.0";

interface CliFlags {
  readonly envFiles: string[];
  readonly schemaPath?: string | undefined;
  readonly examplePath?: string | undefined;
  readonly requiredKeys: string[];
  readonly strictEmpty: boolean;
  readonly includeProcessEnv: boolean;
  readonly json: boolean;
  readonly quiet: boolean;
  readonly help: boolean;
  readonly version: boolean;
}

interface JsonFieldSpec {
  readonly type: "str" | "num" | "bool" | "port" | "url" | "enum";
  readonly values?: readonly string[] | undefined;
  readonly optional?: boolean | undefined;
  readonly default?: string | number | boolean | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly integer?: boolean | undefined;
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly pattern?: string | undefined;
  readonly allowEmpty?: boolean | undefined;
  readonly protocols?: readonly string[] | undefined;
  readonly sensitive?: boolean | undefined;
  readonly describe?: string | undefined;
}

function printHelp(stream: NodeJS.WritableStream = process.stdout): void {
  stream.write(`env-schema-guard v${VERSION}

Zero-dependency TypeScript environment variable validator and .env CLI.

Usage:
  env-schema-guard --env .env [options]

Options:
  --env <path>             .env file to parse and validate (repeatable)
  --schema <path>          Schema file (.json, .js, or .mjs) with typed rules
  --example <path>         Verify every key in .env.example is defined and non-empty
  --required <A,B,C>       Comma-separated required variable names
  --strict-empty           Fail if any key in --env has an empty value
  --include-process-env    Merge process.env underneath loaded --env files
  --json                   Output structured JSON validation report
  --quiet                  Suppress success output
  -h, --help               Show this help message
  -v, --version            Show CLI version

Examples:
  env-schema-guard --env .env
  env-schema-guard --env .env --example .env.example
  env-schema-guard --env .env --schema env.schema.json --json
  env-schema-guard --env .env --required PORT,DATABASE_URL,NODE_ENV
`);
}

function parseArgs(argv: readonly string[]): CliFlags {
  const envFiles: string[] = [];
  const requiredKeys: string[] = [];
  let schemaPath: string | undefined;
  let examplePath: string | undefined;
  let strictEmpty = false;
  let includeProcessEnv = false;
  let json = false;
  let quiet = false;
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;

    switch (arg) {
      case "-h":
      case "--help":
        help = true;
        break;
      case "-v":
      case "--version":
        version = true;
        break;
      case "--strict-empty":
        strictEmpty = true;
        break;
      case "--include-process-env":
        includeProcessEnv = true;
        break;
      case "--json":
        json = true;
        break;
      case "--quiet":
        quiet = true;
        break;
      case "--env": {
        const next = argv[++i];
        if (!next) throw new Error("Missing path after --env");
        envFiles.push(next);
        break;
      }
      case "--schema": {
        const next = argv[++i];
        if (!next) throw new Error("Missing path after --schema");
        schemaPath = next;
        break;
      }
      case "--example": {
        const next = argv[++i];
        if (!next) throw new Error("Missing path after --example");
        examplePath = next;
        break;
      }
      case "--required": {
        const next = argv[++i];
        if (!next) throw new Error("Missing comma-separated keys after --required");
        for (const k of next.split(",")) {
          const trimmed = k.trim();
          if (trimmed.length > 0) requiredKeys.push(trimmed);
        }
        break;
      }
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  return {
    envFiles,
    schemaPath,
    examplePath,
    requiredKeys,
    strictEmpty,
    includeProcessEnv,
    json,
    quiet,
    help,
    version,
  };
}

function parseShorthandSpec(raw: string): JsonFieldSpec {
  let expr = raw.trim();
  let optional = false;
  if (expr.endsWith("?")) {
    optional = true;
    expr = expr.slice(0, -1);
  }
  const colonIdx = expr.indexOf(":");
  const baseType = (colonIdx === -1 ? expr : expr.slice(0, colonIdx)).trim();
  const rest = colonIdx === -1 ? undefined : expr.slice(colonIdx + 1).trim();

  if (baseType === "enum") {
    const values = (rest ?? "")
      .split("|")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (values.length === 0) {
      throw new Error(`Invalid enum shorthand "${raw}". Expected e.g. "enum:dev|staging|prod"`);
    }
    return { type: "enum", values, optional };
  }

  if (baseType !== "str" && baseType !== "num" && baseType !== "bool" && baseType !== "port" && baseType !== "url") {
    throw new Error(`Unknown shorthand validator "${raw}"`);
  }

  if (rest === undefined) {
    return { type: baseType, optional };
  }

  let defaultVal: string | number | boolean = rest;
  if (baseType === "num" || baseType === "port") defaultVal = Number(rest);
  if (baseType === "bool") defaultVal = rest.toLowerCase() === "true" || rest === "1";
  return { type: baseType, default: defaultVal, optional };
}

function buildValidatorFromJson(key: string, specRaw: string | JsonFieldSpec): AnyEnvValidator {
  const spec = typeof specRaw === "string" ? parseShorthandSpec(specRaw) : specRaw;
  let validator: AnyEnvValidator;

  switch (spec.type) {
    case "str":
      validator = str({
        minLength: spec.minLength,
        maxLength: spec.maxLength,
        pattern: spec.pattern ? new RegExp(spec.pattern) : undefined,
        allowEmpty: spec.allowEmpty,
      });
      break;
    case "num":
      validator = num({
        integer: spec.integer,
        min: spec.min,
        max: spec.max,
      });
      break;
    case "bool":
      validator = bool();
      break;
    case "port":
      validator = port();
      break;
    case "url":
      validator = url({ protocols: spec.protocols });
      break;
    case "enum":
      if (!spec.values || spec.values.length === 0) {
        throw new Error(`Schema key "${key}" with type "enum" requires a non-empty values array`);
      }
      validator = enumOf(spec.values as [string, ...string[]]);
      break;
    default:
      throw new Error(`Unsupported schema type for "${key}"`);
  }

  if (spec.default !== undefined) validator = validator.default(spec.default);
  else if (spec.optional) validator = validator.optional();
  if (spec.describe) validator = validator.describe(spec.describe);
  if (spec.sensitive) validator = validator.sensitive();
  return validator;
}

async function loadSchemaFile(schemaPath: string): Promise<EnvSchema> {
  const fullPath = resolve(schemaPath);
  if (!existsSync(fullPath)) {
    throw new Error(`Schema file not found: ${fullPath}`);
  }
  const ext = extname(fullPath).toLowerCase();
  if (ext === ".json") {
    const raw = JSON.parse(readFileSync(fullPath, "utf8")) as Record<string, string | JsonFieldSpec>;
    const schema: EnvSchema = {};
    for (const [key, spec] of Object.entries(raw)) {
      schema[key] = buildValidatorFromJson(key, spec);
    }
    return schema;
  }

  const mod = (await import(pathToFileURL(fullPath).href)) as {
    default?: EnvSchema;
    schema?: EnvSchema;
  };
  const loaded = mod.schema ?? mod.default;
  if (!loaded || typeof loaded !== "object") {
    throw new Error(`Schema module "${schemaPath}" must export "schema" or a default EnvSchema object`);
  }
  return loaded;
}

export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
  io: { stdout: NodeJS.WritableStream; stderr: NodeJS.WritableStream } = {
    stdout: process.stdout,
    stderr: process.stderr,
  },
): Promise<number> {
  let flags: CliFlags;
  try {
    flags = parseArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr.write(`Error: ${msg}\nRun with --help for usage.\n`);
    return 2;
  }

  if (flags.version) {
    io.stdout.write(`env-schema-guard v${VERSION}\n`);
    return 0;
  }

  if (
    flags.help ||
    (flags.envFiles.length === 0 && !flags.schemaPath && !flags.examplePath && flags.requiredKeys.length === 0)
  ) {
    printHelp(io.stdout);
    return 0;
  }

  const source: EnvSource = flags.includeProcessEnv ? { ...process.env } : {};
  const loadedFiles: string[] = [];
  const allWarnings: string[] = [];
  const loadedKeysFromEnvFiles = new Set<string>();

  for (const file of flags.envFiles) {
    const fullPath = resolve(file);
    if (!existsSync(fullPath)) {
      io.stderr.write(`Error: Env file not found: ${fullPath}\n`);
      return 1;
    }
    const content = readFileSync(fullPath, "utf8");
    let parsed;
    try {
      parsed = parseDotEnvDetailed(content);
    } catch (err) {
      if (err instanceof DotEnvParseError) {
        io.stderr.write(`Error in ${file}: ${err.message}\n`);
        return 1;
      }
      throw err;
    }
    loadedFiles.push(file);
    for (const warning of parsed.warnings) {
      allWarnings.push(`${file}: ${warning.message}`);
    }
    for (const [k, v] of Object.entries(parsed.values)) {
      source[k] = v;
      loadedKeysFromEnvFiles.add(k);
    }
  }

  if (!flags.envFiles.length && !flags.includeProcessEnv) {
    Object.assign(source, process.env);
  }

  const schema: EnvSchema = flags.schemaPath ? await loadSchemaFile(flags.schemaPath) : {};

  if (flags.examplePath) {
    const fullExample = resolve(flags.examplePath);
    if (!existsSync(fullExample)) {
      io.stderr.write(`Error: Example file not found: ${fullExample}\n`);
      return 1;
    }
    const exampleParsed = parseDotEnvDetailed(readFileSync(fullExample, "utf8"));
    for (const key of Object.keys(exampleParsed.values)) {
      if (!(key in schema)) {
        schema[key] = str();
      }
    }
  }

  for (const key of flags.requiredKeys) {
    if (!(key in schema)) {
      schema[key] = str();
    }
  }

  if (flags.strictEmpty) {
    for (const key of loadedKeysFromEnvFiles) {
      if (!(key in schema)) {
        schema[key] = str();
      }
    }
  }

  const schemaKeys = Object.keys(schema);
  if (schemaKeys.length === 0) {
    const emptyKeys = [...loadedKeysFromEnvFiles].filter((k) => (source[k] ?? "").trim().length === 0);
    if (flags.json) {
      io.stdout.write(
        `${JSON.stringify(
          {
            ok: true,
            files: loadedFiles,
            keysCount: loadedKeysFromEnvFiles.size,
            emptyKeys,
            warnings: allWarnings,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    if (!flags.quiet) {
      io.stdout.write(
        `OK: Parsed ${loadedKeysFromEnvFiles.size} variable(s) from ${loadedFiles.join(", ")}.\n`,
      );
      for (const w of allWarnings) {
        io.stdout.write(`Warning: ${w}\n`);
      }
      if (emptyKeys.length > 0) {
        io.stdout.write(`Note: Empty value(s) detected: ${emptyKeys.join(", ")}\n`);
      }
    }
    return 0;
  }

  const result = safeValidateEnv(schema, source);
  if (!result.ok) {
    if (flags.json) {
      io.stdout.write(
        `${JSON.stringify(
          {
            ok: false,
            files: loadedFiles,
            issues: result.issues,
            warnings: allWarnings,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      io.stderr.write(`${result.formattedTable}\n`);
      for (const w of allWarnings) {
        io.stderr.write(`Warning: ${w}\n`);
      }
    }
    return 1;
  }

  if (flags.json) {
    io.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          files: loadedFiles,
          validatedKeys: schemaKeys.length,
          warnings: allWarnings,
        },
        null,
        2,
      )}\n`,
    );
  } else if (!flags.quiet) {
    io.stdout.write(`OK: Validated ${schemaKeys.length} environment variable(s).\n`);
    for (const w of allWarnings) {
      io.stdout.write(`Warning: ${w}\n`);
    }
  }
  return 0;
}

function isInvokedAsCli(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isInvokedAsCli()) {
  runCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Error: ${msg}\n`);
      process.exitCode = 1;
    });
}
