// Structured logging level gating (ARCHITECTURE.md §2, added 2026-07-31). Pure unit test — no
// database, no server. `logger.ts` reads `LOG_LEVEL` once at module evaluation, so each case re-imports
// it with a controlled environment, the same pattern `config.test.ts` uses for its own env-dependent
// module.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function loadLoggerWith(level: string | undefined) {
  vi.resetModules();
  vi.stubEnv('LOG_LEVEL', level);
  return import('@/lib/logger');
}

describe('logger level gating', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it('defaults to info when LOG_LEVEL is unset', async () => {
    const { currentLogLevel } = await loadLoggerWith(undefined);
    expect(currentLogLevel).toBe('info');
  });

  it('falls back to info on an unrecognised value rather than throwing', async () => {
    const { currentLogLevel } = await loadLoggerWith('verbose');
    expect(currentLogLevel).toBe('info');
  });

  it('at info, suppresses debug but writes info/warn/error', async () => {
    const { logger } = await loadLoggerWith('info');
    logger.debug('should not appear');
    logger.info('should appear');
    logger.warn('should also appear');
    logger.error('and this too');
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it('at debug, writes everything', async () => {
    const { logger } = await loadLoggerWith('debug');
    logger.debug('now visible');
    logger.info('also visible');
    expect(logSpy).toHaveBeenCalledTimes(2);
  });

  it('at error, suppresses debug/info/warn', async () => {
    const { logger } = await loadLoggerWith('error');
    logger.debug('no');
    logger.info('no');
    logger.warn('no');
    logger.error('yes');
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('writes one JSON line with time, level and msg', async () => {
    const { logger } = await loadLoggerWith('info');
    logger.info('hello', { task: 'rebuild-scan', count: 3 });
    const line = logSpy.mock.calls[0]?.[0] as string;
    const parsed = JSON.parse(line);
    expect(parsed.level).toBe('info');
    expect(parsed.msg).toBe('hello');
    expect(parsed.task).toBe('rebuild-scan');
    expect(parsed.count).toBe(3);
    expect(typeof parsed.time).toBe('string');
  });

  it('is case-insensitive on the configured level', async () => {
    const { currentLogLevel } = await loadLoggerWith('DEBUG');
    expect(currentLogLevel).toBe('debug');
  });
});
