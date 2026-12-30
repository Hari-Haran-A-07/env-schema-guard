export interface StrOptions {
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly pattern?: RegExp | undefined;
  readonly allowEmpty?: boolean | undefined;
}

export interface NumOptions {
  readonly integer?: boolean | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

export interface UrlOptions {
  readonly protocols?: readonly string[] | undefined;
}

export interface EnvValidator<
  TOutput,
  IsOptional extends boolean = false,
  HasDefault extends boolean = false,
> {
  readonly kind: string;
  readonly expected: string;
  readonly isOptional: IsOptional;
  readonly hasDefault: HasDefault;
  readonly allowEmpty: boolean;
  readonly isSensitive: boolean;
  readonly description?: string | undefined;
  readonly defaultValue?: TOutput | undefined;
  readonly parse: (raw: string) => TOutput;
  optional(): EnvValidator<TOutput, true, false>;
  default(value: TOutput): EnvValidator<TOutput, false, true>;
  describe(text: string): EnvValidator<TOutput, IsOptional, HasDefault>;
  sensitive(): EnvValidator<TOutput, IsOptional, HasDefault>;
}

/** Error thrown by a field parser when raw env input fails type or constraint checks. */
export class FieldParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FieldParseError";
  }
}

interface ValidatorConfig<TOutput, IsOptional extends boolean, HasDefault extends boolean> {
  readonly kind: string;
  readonly expected: string;
  readonly isOptional: IsOptional;
  readonly hasDefault: HasDefault;
  readonly allowEmpty: boolean;
  readonly isSensitive: boolean;
  readonly description?: string | undefined;
  readonly defaultValue?: TOutput | undefined;
  readonly parse: (raw: string) => TOutput;
}

function makeValidator<TOutput, IsOptional extends boolean = false, HasDefault extends boolean = false>(
  cfg: ValidatorConfig<TOutput, IsOptional, HasDefault>,
): EnvValidator<TOutput, IsOptional, HasDefault> {
  return {
    kind: cfg.kind,
    expected: cfg.expected,
    isOptional: cfg.isOptional,
    hasDefault: cfg.hasDefault,
    allowEmpty: cfg.allowEmpty,
    isSensitive: cfg.isSensitive,
    description: cfg.description,
    defaultValue: cfg.defaultValue,
    parse: cfg.parse,
    optional() {
      return makeValidator<TOutput, true, false>({
        ...cfg,
        isOptional: true,
        hasDefault: false,
        defaultValue: undefined,
      });
    },
    default(value: TOutput) {
      return makeValidator<TOutput, false, true>({
        ...cfg,
        isOptional: false,
        hasDefault: true,
        defaultValue: value,
      });
    },
    describe(text: string) {
      return makeValidator<TOutput, IsOptional, HasDefault>({
        ...cfg,
        description: text,
      });
    },
    sensitive() {
      return makeValidator<TOutput, IsOptional, HasDefault>({
        ...cfg,
        isSensitive: true,
      });
    },
  };
}

/** Validates a string environment variable with optional length and regex constraints. */
export function str(options: StrOptions = {}): EnvValidator<string> {
  const parts: string[] = ["string"];
  if (options.minLength !== undefined) parts.push(`minLength=${options.minLength}`);
  if (options.maxLength !== undefined) parts.push(`maxLength=${options.maxLength}`);
  if (options.pattern !== undefined) parts.push(`pattern=${options.pattern.source}`);

  return makeValidator<string>({
    kind: "str",
    expected: parts.join(", "),
    isOptional: false,
    hasDefault: false,
    allowEmpty: options.allowEmpty ?? false,
    isSensitive: false,
    parse(raw: string): string {
      if (!options.allowEmpty && raw.length === 0) {
        throw new FieldParseError("String cannot be empty");
      }
      if (options.minLength !== undefined && raw.length < options.minLength) {
        throw new FieldParseError(`Expected length >= ${options.minLength} (got ${raw.length})`);
      }
      if (options.maxLength !== undefined && raw.length > options.maxLength) {
        throw new FieldParseError(`Expected length <= ${options.maxLength} (got ${raw.length})`);
      }
      if (options.pattern !== undefined && !options.pattern.test(raw)) {
        throw new FieldParseError(`Value does not match ${options.pattern.toString()}`);
      }
      return raw;
    },
  });
}

/** Validates a numeric environment variable with optional integer and range constraints. */
export function num(options: NumOptions = {}): EnvValidator<number> {
  const parts: string[] = [options.integer ? "integer" : "number"];
  if (options.min !== undefined) parts.push(`min=${options.min}`);
  if (options.max !== undefined) parts.push(`max=${options.max}`);

  return makeValidator<number>({
    kind: "num",
    expected: parts.join(", "),
    isOptional: false,
    hasDefault: false,
    allowEmpty: false,
    isSensitive: false,
    parse(raw: string): number {
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        throw new FieldParseError("Expected a valid number");
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        throw new FieldParseError(`"${raw}" is not a valid finite number`);
      }
      if (options.integer && !Number.isInteger(parsed)) {
        throw new FieldParseError(`Expected an integer (got ${parsed})`);
      }
      if (options.min !== undefined && parsed < options.min) {
        throw new FieldParseError(`Expected >= ${options.min} (got ${parsed})`);
      }
      if (options.max !== undefined && parsed > options.max) {
        throw new FieldParseError(`Expected <= ${options.max} (got ${parsed})`);
      }
      return parsed;
    },
  });
}

const TRUE_VALUES = new Set(["true", "1", "yes", "on"]);
const FALSE_VALUES = new Set(["false", "0", "no", "off"]);

/** Validates boolean flags (`true/1/yes/on` or `false/0/no/off`, case-insensitive). */
export function bool(): EnvValidator<boolean> {
  return makeValidator<boolean>({
    kind: "bool",
    expected: "true | false | 1 | 0 | yes | no | on | off",
    isOptional: false,
    hasDefault: false,
    allowEmpty: false,
    isSensitive: false,
    parse(raw: string): boolean {
      const normalized = raw.trim().toLowerCase();
      if (TRUE_VALUES.has(normalized)) return true;
      if (FALSE_VALUES.has(normalized)) return false;
      throw new FieldParseError(`Expected boolean (true/false/1/0/yes/no/on/off), got "${raw}"`);
    },
  });
}

/** Validates an integer TCP/UDP port number (`1`–`65535`). */
export function port(): EnvValidator<number> {
  return makeValidator<number>({
    kind: "port",
    expected: "port (1..65535)",
    isOptional: false,
    hasDefault: false,
    allowEmpty: false,
    isSensitive: false,
    parse(raw: string): number {
      const trimmed = raw.trim();
      const parsed = Number(trimmed);
      if (trimmed.length === 0 || !Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new FieldParseError(`Expected an integer port between 1 and 65535 (got "${raw}")`);
      }
      return parsed;
    },
  });
}

/** Validates a URL string using the built-in `URL` parser, optionally restricted by protocol. */
export function url(options: UrlOptions = {}): EnvValidator<string> {
  const normalizedProtocols = options.protocols?.map((p) => (p.endsWith(":") ? p.toLowerCase() : `${p.toLowerCase()}:`));
  const expected =
    normalizedProtocols && normalizedProtocols.length > 0
      ? `URL (${normalizedProtocols.join(", ")})`
      : "valid URL";

  return makeValidator<string>({
    kind: "url",
    expected,
    isOptional: false,
    hasDefault: false,
    allowEmpty: false,
    isSensitive: false,
    parse(raw: string): string {
      const trimmed = raw.trim();
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw new FieldParseError(`Invalid URL "${raw}"`);
      }
      if (normalizedProtocols && normalizedProtocols.length > 0 && !normalizedProtocols.includes(parsed.protocol)) {
        throw new FieldParseError(
          `Expected protocol in [${normalizedProtocols.join(", ")}], got "${parsed.protocol}"`,
        );
      }
      return trimmed;
    },
  });
}

/** Validates that the value strictly matches one of the provided string literals. */
export function enumOf<const T extends readonly [string, ...string[]]>(
  values: T,
): EnvValidator<T[number]> {
  const allowed = new Set<string>(values);
  return makeValidator<T[number]>({
    kind: "enum",
    expected: values.join(" | "),
    isOptional: false,
    hasDefault: false,
    allowEmpty: false,
    isSensitive: false,
    parse(raw: string): T[number] {
      const trimmed = raw.trim();
      if (!allowed.has(trimmed)) {
        throw new FieldParseError(`Expected one of [${values.join(", ")}], got "${raw}"`);
      }
      return trimmed as T[number];
    },
  });
}
