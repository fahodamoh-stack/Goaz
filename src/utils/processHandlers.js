'use strict';

function formatProcessError(err) {
  if (err && err.stack) return err.stack;
  if (err && err.message) return err.message;
  return String(err);
}

// One signature per distinct rejection. A failing socket can reject the same
// way hundreds of times a minute; the host's log is the thing being protected
// here, so the first one gets the full stack and the rest are counted.
const rejectionLog = new Map();
const MAX_SIGNATURES = 50;
const SUMMARY_INTERVAL_MS = 60 * 1000;

function rejectionSignature(err) {
  const message = (err && (err.message || err.code)) || String(err);
  const stack = err && typeof err.stack === 'string' ? err.stack.split('\n')[1] || '' : '';
  return `${message} @ ${stack.trim()}`.slice(0, 300);
}

function handleUnhandledRejection(
  err,
  logger = console,
  { now = Date.now(), intervalMs = SUMMARY_INTERVAL_MS, limit = MAX_SIGNATURES } = {},
) {
  const signature = rejectionSignature(err);
  const entry = rejectionLog.get(signature) || { count: 0, firstAt: now, lastSummaryAt: 0 };
  entry.count += 1;

  if (entry.count === 1) {
    logger.error(`[main] unhandledRejection: ${formatProcessError(err)}`);
    entry.lastSummaryAt = now;
  } else if (now - entry.lastSummaryAt >= intervalMs) {
    logger.error(
      `[main] unhandledRejection repeated: ${signature} x${entry.count} since ${new Date(entry.firstAt).toISOString()} (further repeats suppressed)`,
    );
    entry.lastSummaryAt = now;
  }

  rejectionLog.set(signature, entry);
  if (rejectionLog.size > limit) {
    // Forget the oldest signature so the map cannot grow without bound.
    const oldest = [...rejectionLog.entries()].sort((a, b) => a[1].firstAt - b[1].firstAt)[0];
    if (oldest) rejectionLog.delete(oldest[0]);
  }
  return { exited: false, signature, count: entry.count, suppressed: entry.count > 1 };
}

/** Test hook: forget every counted rejection. */
function resetRejectionLog() {
  rejectionLog.clear();
}

async function handleUncaughtException(
  err,
  {
    logger = console,
    shutdownFn = async () => {},
    noteCrashFn = () => ({ count: 0 }),
    crashLimit = 3,
    crashWindowMs = 5 * 60 * 1000,
    crashLoopDelayMs = 60 * 1000,
    exit = process.exit,
    setTimeoutFn = setTimeout,
  } = {},
) {
  logger.error(`[main] uncaughtException: ${formatProcessError(err)}`);
  const crash = noteCrashFn() || { count: 0 };
  logger.error(`[main] crash ${crash.count}/${crashLimit} within ${Math.round(crashWindowMs / 1000)}s`);
  await shutdownFn();
  if (crash.count >= crashLimit) {
    logger.error(`[main] crash loop detected; delaying exit ${crashLoopDelayMs}ms to slow restarts`);
    await new Promise((resolve) => setTimeoutFn(resolve, crashLoopDelayMs));
  }
  exit(1);
  return { exited: true, crash };
}

module.exports = {
  formatProcessError,
  handleUnhandledRejection,
  handleUncaughtException,
  resetRejectionLog,
  rejectionSignature,
};
