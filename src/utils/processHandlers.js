'use strict';

function formatProcessError(err) {
  if (err && err.stack) return err.stack;
  if (err && err.message) return err.message;
  return String(err);
}

function handleUnhandledRejection(err, logger = console) {
  logger.error(`[main] unhandledRejection: ${formatProcessError(err)}`);
  return { exited: false };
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

module.exports = { formatProcessError, handleUnhandledRejection, handleUncaughtException };
