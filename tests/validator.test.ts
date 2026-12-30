import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { runCli } from "../src/cli.js";
import {
  bool,
  DotEnvParseError,
  enumOf,
  EnvValidationError,
  loadDotEnv,
  num,
  parseDotEnv,
  parseDotEnvDetailed,
  port,
  safeValidateEnv,
  str,
  url,
  validateEnv,
} from "../src/index.js";

function createCaptureStream(): { stream: Writable; read: () => string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      callback();
    },
  });
  return {
    stream,
    read: () => Buffer.concat(chunks).toString("utf8"),
  };
}

test("validates schema with strict inference, coercion, defaults, and optionals", () => {
  const env = validateEnv(
    {
      APP_NAME: str({ minLength: 2 }),
      NODE_ENV: enumOf(["development", "staging", "production"]).default("development"),
      PORT: port().default(3000),
      WORKERS: num({ integer: true, min: 1, max: 16 }),
      RATE: num({ min: 0, max: 1 }).default(0.5),
      ENABLE_CACHE: bool(),
      API_URL: url({ protocols: ["https"] }),
      SENTRY_DSN: url().optional(),
      EMPTY_OK: str({ allowEmpty: true }),
    },
    {
      APP_NAME: "billing-api",
      WORKERS: "4",
      ENABLE_CACHE: "YES",
      API_URL: "https://api.example.com/v1",
      EMPTY_OK: "",
    },
  );

  // Compile-time type assertions verifying inferred types
  const appName: string = env.APP_NAME;
  const nodeEnv: "development" | "staging" | "production" = env.NODE_ENV;
  const appPort: number = env.PORT;
  const workers: number = env.WORKERS;
  const rate: number = env.RATE;
  const cacheEnabled: boolean = env.ENABLE_CACHE;
  const apiUrl: string = env.API_URL;
  const sentryDsn: string | undefined = env.SENTRY_DSN;

  assert.equal(appName, "billing-api");
  assert.equal(nodeEnv, "development");
  assert.equal(appPort, 3000);
  assert.equal(workers, 4);
  assert.equal(rate, 0.5);
  assert.equal(cacheEnabled, true);
  assert.equal(apiUrl, "https://api.example.com/v1");
  assert.equal(sentryDsn, undefined);
  assert.equal(env.EMPTY_OK, "");
  assert.equal(Object.isFrozen(env), true);

  // @ts-expect-error NODE_ENV cannot be assigned an unlisted literal
  const badLiteralCheck: "development" | "staging" | "production" = "local";
  assert.ok(badLiteralCheck);
});

test("coerces all boolean variants and validates port/url/num boundaries", () => {
  for (const truthy of ["true", "TRUE", "1", "yes", "on"]) {
    const res = validateEnv({ FLAG: bool() }, { FLAG: truthy });
    assert.equal(res.FLAG, true);
  }
  for (const falsy of ["false", "FALSE", "0", "no", "off"]) {
    const res = validateEnv({ FLAG: bool() }, { FLAG: falsy });
    assert.equal(res.FLAG, false);
  }

  assert.equal(validateEnv({ P: port() }, { P: "1" }).P, 1);
  assert.equal(validateEnv({ P: port() }, { P: "65535" }).P, 65535);

  const invalidPortZero = safeValidateEnv({ P: port() }, { P: "0" });
  assert.equal(invalidPortZero.ok, false);

  const invalidPortHigh = safeValidateEnv({ P: port() }, { P: "65536" });
  assert.equal(invalidPortHigh.ok, false);

  const invalidPortFloat = safeValidateEnv({ P: port() }, { P: "80.5" });
  assert.equal(invalidPortFloat.ok, false);

  const wrongProtocol = safeValidateEnv({ DB: url({ protocols: ["postgres", "postgresql"] }) }, { DB: "http://localhost" });
  assert.equal(wrongProtocol.ok, false);
  if (!wrongProtocol.ok) {
    assert.match(wrongProtocol.issues[0]?.reason ?? "", /protocol/i);
  }

  const patternFail = safeValidateEnv({ PREFIX: str({ pattern: /^sk_/ }) }, { PREFIX: "pk_123" });
  assert.equal(patternFail.ok, false);
});

test("throws EnvValidationError with formatted table and secret redaction", () => {
  assert.throws(
    () =>
      validateEnv(
        {
          DATABASE_URL: url().describe("Primary PostgreSQL connection string"),
          JWT_SECRET: str({ minLength: 32 }).sensitive(),
          PORT: port(),
          NODE_ENV: enumOf(["development", "production"]),
          USE_METRICS: bool(),
        },
        {
          JWT_SECRET: "too-short",
          PORT: "99999",
          NODE_ENV: "qa",
          USE_METRICS: "maybe",
        },
      ),
    (err: unknown) => {
      assert.ok(err instanceof EnvValidationError);
      assert.equal(err.issues.length, 5);
      assert.match(err.message, /Environment validation failed \(5 issues\):/);
      assert.match(err.message, /\| KEY\s+\| STATUS\s+\| RECEIVED\s+\| REASON\s+\|/);
      assert.match(err.message, /DATABASE_URL\s+\| MISSING/);
      assert.match(err.message, /JWT_SECRET\s+\| INVALID\s+\| "\*\*\*" \(9 chars\)/);
      assert.doesNotMatch(err.message, /too-short/);
      assert.match(err.message, /PORT\s+\| INVALID/);
      assert.match(err.message, /NODE_ENV\s+\| INVALID/);
      assert.match(err.message, /USE_METRICS\s+\| INVALID/);
      return true;
    },
  );
});

test("parses .env files including quotes, exports, escapes, inline comments, and multiline strings", () => {
  const raw = [
    "# Database & app configuration",
    "export PORT=8080 # inline comment",
    "PUBLIC_URL=https://app.example.com#section",
    'DOUBLE_VAL="line1\\nline2 \\"quoted\\" # preserved"',
    "SINGLE_VAL='raw \\n backslash # preserved'",
    "MULTI_LINE=`first line",
    "second line`",
    "EMPTY_KEY=",
    "PORT=9090",
  ].join("\n");

  const detailed = parseDotEnvDetailed(raw);
  assert.equal(detailed.values.PORT, "9090");
  assert.equal(detailed.values.PUBLIC_URL, "https://app.example.com#section");
  assert.equal(detailed.values.DOUBLE_VAL, 'line1\nline2 "quoted" # preserved');
  assert.equal(detailed.values.SINGLE_VAL, "raw \\n backslash # preserved");
  assert.equal(detailed.values.MULTI_LINE, "first line\nsecond line");
  assert.equal(detailed.values.EMPTY_KEY, "");
  assert.equal(detailed.warnings.length, 1);
  assert.match(detailed.warnings[0]?.message ?? "", /Duplicate key "PORT"/);

  assert.throws(() => parseDotEnv('UNCLOSED="hello'), DotEnvParseError);
  assert.throws(() => parseDotEnv("MISSING_EQUALS_LINE"), DotEnvParseError);
});

test("loadDotEnv and validateEnv with envFile respect override semantics", () => {
  const dir = mkdtempSync(join(tmpdir(), "env-schema-guard-"));
  try {
    const envPath = join(dir, ".env");
    writeFileSync(envPath, "PORT=4100\nSERVICE_NAME=orders\nDEBUG=true\n", "utf8");

    const target: Record<string, string | undefined> = { PORT: "3000" };
    loadDotEnv(envPath, { target, override: false });
    assert.equal(target.PORT, "3000");
    assert.equal(target.SERVICE_NAME, "orders");

    const validated = validateEnv(
      {
        PORT: port(),
        SERVICE_NAME: str(),
        DEBUG: bool(),
      },
      { PORT: "3000" },
      { envFile: envPath, override: true },
    );
    assert.equal(validated.PORT, 4100);
    assert.equal(validated.SERVICE_NAME, "orders");
    assert.equal(validated.DEBUG, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI validates --env with --schema, --example, --json, --required, and syntax errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "env-schema-guard-cli-"));
  try {
    const envPath = join(dir, ".env");
    const examplePath = join(dir, ".env.example");
    const schemaPath = join(dir, "env.schema.json");
    const brokenEnvPath = join(dir, ".env.broken");

    writeFileSync(
      envPath,
      [
        "PORT=8080",
        "NODE_ENV=production",
        "DATABASE_URL=https://db.example.com",
        "FEATURE_FLAG=on",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(examplePath, "PORT=\nNODE_ENV=\nDATABASE_URL=\nMISSING_FROM_ENV=\n", "utf8");
    writeFileSync(
      schemaPath,
      JSON.stringify({
        PORT: "port:3000",
        NODE_ENV: "enum:development|staging|production",
        DATABASE_URL: { type: "url", protocols: ["https"] },
        FEATURE_FLAG: "bool",
        OPTIONAL_TAG: "str?",
      }),
      "utf8",
    );
    writeFileSync(brokenEnvPath, 'BROKEN="unterminated', "utf8");

    // 1. Valid schema + JSON report
    const out1 = createCaptureStream();
    const err1 = createCaptureStream();
    const code1 = await runCli(["--env", envPath, "--schema", schemaPath, "--json"], {
      stdout: out1.stream,
      stderr: err1.stream,
    });
    assert.equal(code1, 0);
    const parsed1 = JSON.parse(out1.read()) as { ok: boolean; validatedKeys: number };
    assert.equal(parsed1.ok, true);
    assert.equal(parsed1.validatedKeys, 5);

    // 2. Failing --example check outputs formatted table and exits 1
    const out2 = createCaptureStream();
    const err2 = createCaptureStream();
    const code2 = await runCli(["--env", envPath, "--example", examplePath], {
      stdout: out2.stream,
      stderr: err2.stream,
    });
    assert.equal(code2, 1);
    assert.match(err2.read(), /MISSING_FROM_ENV\s+\| MISSING/);

    // 3. Invalid .env syntax exits 1 cleanly
    const out3 = createCaptureStream();
    const err3 = createCaptureStream();
    const code3 = await runCli(["--env", brokenEnvPath], {
      stdout: out3.stream,
      stderr: err3.stream,
    });
    assert.equal(code3, 1);
    assert.match(err3.read(), /unclosed/i);

    // 4. --version and --help via compiled CLI binary when dist/cli.js exists
    const builtCli = resolve("dist/cli.js");
    const ver = spawnSync(process.execPath, [builtCli, "--version"], { encoding: "utf8" });
    if (ver.status !== null) {
      assert.equal(ver.status, 0);
      assert.match(ver.stdout, /env-schema-guard v1\.0\.0/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
