// Structured JSON logging (backend/), gated by `LOG_LEVEL` — ARCHITECTURE.md §8 is precise about what
// does and doesn't get logged (routine 4xx refusals never are; an unhandled 500 always is, through
// `errorHandler`/`describeError` in src/lib/errors.ts). Until now the volume of what *does* get logged
// had no dial: every line was a plain `console.*` call with no level and no consistent shape, so turning
// the volume up to debug a real incident meant editing source and redeploying.
//
// This module doesn't replace those call sites — `describeError`/`summarizeError` already hold the
// redaction discipline golden rule §2 #5 requires (bound query params stripped, only `AppError`/`Error`
// messages surfaced), and rewriting every log line in the codebase is a much larger change than "add a
// level dial" (AGENTS.md §11 — stay on scope). What it gives the rest of the app is one place to log a
// line as structured JSON at a level, for anything written from here on, and it is used for the
// operator-facing lines this task adds (health, alerts, maintenance mode).
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LEVELS)[number];

function isLogLevel(value: string): value is LogLevel {
  return (LEVELS as readonly string[]).includes(value);
}

/**
 * `LOG_LEVEL` — how much gets written, without a redeploy. Defaults to `info`: the level every existing
 * `console.log`/`console.warn` boot line in `src/index.ts` already logs at, so a deployment that never
 * sets this sees no change in volume. An unrecognised value falls back to the default rather than
 * throwing — a malformed env var should not be the reason the API fails to boot (AGENTS.md §12 "fail
 * safe").
 */
const configuredLevel = (process.env.LOG_LEVEL ?? 'info').toLowerCase();
export const currentLogLevel: LogLevel = isLogLevel(configuredLevel) ? configuredLevel : 'info';

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function shouldLog(level: LogLevel): boolean {
  return RANK[level] >= RANK[currentLogLevel];
}

export interface LogFields {
  [key: string]: string | number | boolean | null | undefined;
}

/**
 * Writes one structured line, or nothing at all when it's below the configured level.
 *
 * `fields` is a flat, JSON-safe map rather than an arbitrary object — the same shape every line takes,
 * so a log aggregator can index on `level`/`msg`/`task` without guessing at nesting. Callers pass
 * already-safe values (a task name, a status, a byte count) exactly as `maintenance_runs.summary`
 * already does; this module does no redaction of its own because nothing reaches it that could carry a
 * secret — no caller here ever has a token or a key to hand.
 */
function write(level: LogLevel, msg: string, fields?: LogFields): void {
  if (!shouldLog(level)) return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields });
  // error/warn to stderr, debug/info to stdout — the conventional split, and what lets a host's log
  // viewer filter by stream without parsing JSON first.
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

export const logger = {
  debug: (msg: string, fields?: LogFields) => write('debug', msg, fields),
  info: (msg: string, fields?: LogFields) => write('info', msg, fields),
  warn: (msg: string, fields?: LogFields) => write('warn', msg, fields),
  error: (msg: string, fields?: LogFields) => write('error', msg, fields),
};
