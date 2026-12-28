'use strict';

const { spawn } = require('node:child_process');
const { TimeoutError } = require('./errors');
const { makeProcessTmp, removeTmpDir, envWithTmp } = require('../ensureYtDlp');

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Run a command, capture stdout/stderr, and always finish (resolve or reject)
 * within timeoutMs. Used for short-lived yt-dlp metadata calls.
 *
 * `tmpRoot` gives the child a private TMPDIR (yt-dlp extracts itself there)
 * that is removed after the child exits, including after a timeout SIGKILL.
 */
function runCommand(command, args, options = {}) {
  const {
    timeoutMs = 20000,
    maxBytes = DEFAULT_MAX_BYTES,
    logger = null,
    label = command,
    env = process.env,
    tmpRoot = null,
  } = options;
  const processTmp = tmpRoot ? makeProcessTmp(tmpRoot) : null;
  const childEnv = envWithTmp(env, processTmp);

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv, windowsHide: true });
    } catch (error) {
      removeTmpDir(processTmp);
      reject(error);
      return;
    }

    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let cleanupTimer = null;

    const cleanupTmp = () => {
      if (cleanupTimer) {
        clearTimeout(cleanupTimer);
        cleanupTimer = null;
      }
      removeTmpDir(processTmp);
    };

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      // If the close event never arrives, still try to reclaim the temp dir.
      cleanupTimer = setTimeout(cleanupTmp, 5000);
      if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
      finish(reject, new TimeoutError(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdoutBytes >= maxBytes) return;
      stdoutBytes += chunk.length;
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderrBytes >= maxBytes) return;
      stderrBytes += chunk.length;
      stderr.push(chunk);
    });

    child.on('error', (error) => {
      cleanupTmp();
      finish(reject, error);
    });

    child.on('close', (code, signal) => {
      cleanupTmp();
      if (timedOut) return;
      const out = Buffer.concat(stdout).toString('utf8');
      const err = Buffer.concat(stderr).toString('utf8');
      if (code !== 0) {
        const error = new Error(
          `${label} exited with code ${code}${signal ? ` signal ${signal}` : ''}: ${err.trim().slice(-400)}`,
        );
        error.code = 'EPROCESS';
        error.stderr = err;
        error.exitCode = code;
        if (logger) logger.debug('child process failed', { label, code, stderr: err.trim().slice(0, 400) });
        finish(reject, error);
        return;
      }
      finish(resolve, { stdout: out, stderr: err, code });
    });
  });
}

/**
 * Start a long-running child process and return a handle that can always be
 * cleaned up. Used for the yt-dlp -> ffmpeg audio pipeline.
 */
function startProcess(command, args, options = {}) {
  const { env = process.env, logger = null, label = command, tmpRoot = null } = options;
  const processTmp = tmpRoot ? makeProcessTmp(tmpRoot) : null;
  const childEnv = envWithTmp(env, processTmp);
  // stdin must be a pipe: ffmpeg reads the yt-dlp stream from encoder.child.stdin.
  let child;
  try {
    child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv, windowsHide: true });
  } catch (error) {
    removeTmpDir(processTmp);
    throw error;
  }

  let killed = false;
  const stderrChunks = [];

  // Reclaim the child's private temp dir after it exits, even when killed.
  child.on('close', () => removeTmpDir(processTmp));
  child.on('error', () => removeTmpDir(processTmp));

  child.stderr.on('data', (chunk) => {
    if (stderrChunks.length < 200) stderrChunks.push(chunk);
  });
  child.stdout.on('error', (error) => {
    if (logger) logger.debug('stdout stream error', { label, error: error.message });
  });

  return {
    child,
    stdout: child.stdout,
    stderr: child.stderr,
    get pid() {
      return child.pid;
    },
    get killed() {
      return killed;
    },
    stderrText() {
      return Buffer.concat(stderrChunks).toString('utf8').trim();
    },
    kill(signal = 'SIGKILL') {
      if (killed) return;
      killed = true;
      try {
        child.kill(signal);
      } catch {
        // Already exited.
      }
    },
    onExit(handler) {
      child.on('close', handler);
    },
    onError(handler) {
      child.on('error', handler);
    },
  };
}

module.exports = { runCommand, startProcess };
