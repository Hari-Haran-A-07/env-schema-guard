import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface DotEnvParseWarning {
  readonly line: number;
  readonly key: string;
  readonly message: string;
}

export interface DotEnvParseResult {
  readonly values: Record<string, string>;
  readonly warnings: readonly DotEnvParseWarning[];
}

export interface LoadDotEnvOptions {
  readonly override?: boolean | undefined;
  readonly target?: Record<string, string | undefined> | undefined;
}

/** Error raised when a `.env` file contains malformed syntax or unclosed quotes. */
export class DotEnvParseError extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(`Invalid .env syntax on line ${line}: ${message}`);
    this.name = "DotEnvParseError";
    this.line = line;
  }
}

const KEY_PATTERN = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)$/;

function unescapeDoubleQuoted(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch ?? "";
      continue;
    }
    const next = raw[i + 1];
    switch (next) {
      case "n":
        out += "\n";
        i++;
        break;
      case "r":
        out += "\r";
        i++;
        break;
      case "t":
        out += "\t";
        i++;
        break;
      case '"':
        out += '"';
        i++;
        break;
      case "\\":
        out += "\\";
        i++;
        break;
      default:
        out += ch;
        break;
    }
  }
  return out;
}

function stripUnquotedComment(raw: string): string {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "#" && (i === 0 || /\s/.test(raw[i - 1] ?? ""))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function consumeQuotedValue(
  input: string,
  startIdx: number,
  quote: '"' | "'" | "`",
  startLine: number,
): { value: string; nextIdx: number; line: number } {
  let i = startIdx + 1;
  let line = startLine;
  let buf = "";

  while (i < input.length) {
    const ch = input[i];
    if (quote === '"' && ch === "\\" && i + 1 < input.length) {
      const next = input[i + 1] ?? "";
      buf += ch + next;
      if (next === "\n") line++;
      i += 2;
      continue;
    }
    if (ch === quote) {
      // Ignore trailing inline comment up to end of current line.
      let tail = i + 1;
      let trailing = "";
      while (tail < input.length && input[tail] !== "\n" && input[tail] !== "\r") {
        trailing += input[tail] ?? "";
        tail++;
      }
      const trimmedTail = trailing.trim();
      if (trimmedTail.length > 0 && !trimmedTail.startsWith("#")) {
        throw new DotEnvParseError(`unexpected trailing characters after closing ${quote}`, line);
      }
      return {
        value: quote === '"' ? unescapeDoubleQuoted(buf) : buf,
        nextIdx: tail,
        line,
      };
    }
    if (ch === "\r" && input[i + 1] === "\n") {
      buf += "\n";
      line++;
      i += 2;
      continue;
    }
    if (ch === "\n") {
      line++;
    }
    buf += ch ?? "";
    i++;
  }

  throw new DotEnvParseError(`unclosed ${quote} quote`, startLine);
}

/**
 * Parses `.env` content into key/value pairs and non-fatal duplicate-key warnings.
 * Supports `export KEY=VALUE`, comments, quotes (`"`, `'`, `` ` ``), escapes, and multi-line values.
 */
export function parseDotEnvDetailed(content: string): DotEnvParseResult {
  const normalized = content.replace(/^\uFEFF/, "");
  const values: Record<string, string> = {};
  const warnings: DotEnvParseWarning[] = [];
  const seen = new Map<string, number>();

  let idx = 0;
  let line = 1;

  while (idx < normalized.length) {
    // Advance past blank whitespace on line start.
    while (idx < normalized.length && (normalized[idx] === " " || normalized[idx] === "\t")) {
      idx++;
    }
    if (idx >= normalized.length) break;

    const current = normalized[idx];
    if (current === "\r" || current === "\n") {
      if (current === "\r" && normalized[idx + 1] === "\n") idx += 2;
      else idx++;
      line++;
      continue;
    }

    if (current === "#") {
      while (idx < normalized.length && normalized[idx] !== "\n" && normalized[idx] !== "\r") {
        idx++;
      }
      continue;
    }

    const eqIdx = normalized.indexOf("=", idx);
    const nlIdx = normalized.indexOf("\n", idx);
    const crIdx = normalized.indexOf("\r", idx);
    const lineEnd =
      nlIdx === -1 && crIdx === -1
        ? normalized.length
        : Math.min(nlIdx === -1 ? normalized.length : nlIdx, crIdx === -1 ? normalized.length : crIdx);

    if (eqIdx === -1 || eqIdx > lineEnd) {
      const badLine = normalized.slice(idx, lineEnd).trim();
      throw new DotEnvParseError(`expected KEY=VALUE assignment, got "${badLine}"`, line);
    }

    const rawKey = normalized.slice(idx, eqIdx).trim();
    const match = KEY_PATTERN.exec(rawKey);
    if (!match || !match[1]) {
      throw new DotEnvParseError(`invalid variable name "${rawKey}"`, line);
    }
    const key = match[1];
    const entryLine = line;

    idx = eqIdx + 1;
    while (idx < normalized.length && (normalized[idx] === " " || normalized[idx] === "\t")) {
      idx++;
    }

    let value = "";
    const firstValChar = normalized[idx];
    if (firstValChar === '"' || firstValChar === "'" || firstValChar === "`") {
      const consumed = consumeQuotedValue(normalized, idx, firstValChar, entryLine);
      value = consumed.value;
      idx = consumed.nextIdx;
      line = consumed.line;
    } else {
      let end = idx;
      while (end < normalized.length && normalized[end] !== "\n" && normalized[end] !== "\r") {
        end++;
      }
      value = stripUnquotedComment(normalized.slice(idx, end));
      idx = end;
    }

    const priorLine = seen.get(key);
    if (priorLine !== undefined) {
      warnings.push({
        line: entryLine,
        key,
        message: `Duplicate key "${key}" overwrites earlier definition on line ${priorLine}`,
      });
    }
    seen.set(key, entryLine);
    values[key] = value;

    if (idx < normalized.length) {
      if (normalized[idx] === "\r" && normalized[idx + 1] === "\n") {
        idx += 2;
        line++;
      } else if (normalized[idx] === "\n" || normalized[idx] === "\r") {
        idx++;
        line++;
      }
    }
  }

  return { values, warnings };
}

/** Parses `.env` content into a plain `Record<string, string>`. */
export function parseDotEnv(content: string): Record<string, string> {
  return parseDotEnvDetailed(content).values;
}

/** Reads a `.env` file from disk and merges parsed keys into `target` (default `process.env`). */
export function loadDotEnv(filePath = ".env", options: LoadDotEnvOptions = {}): Record<string, string> {
  const fullPath = resolve(filePath);
  const content = readFileSync(fullPath, "utf8");
  const parsed = parseDotEnv(content);
  const target = options.target ?? process.env;
  const override = options.override ?? false;

  for (const [key, value] of Object.entries(parsed)) {
    if (override || target[key] === undefined) {
      target[key] = value;
    }
  }
  return parsed;
}
