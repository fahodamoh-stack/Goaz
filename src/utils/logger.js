'use strict';

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

function write(level, ...args) {
  const line = `[${stamp()}] [${level}]`;
  if (level === 'ERROR') console.error(line, ...args);
  else if (level === 'WARN') console.warn(line, ...args);
  else console.log(line, ...args);
}

module.exports = {
  info: (...a) => write('INFO', ...a),
  ok: (...a) => write('OK', ...a),
  warn: (...a) => write('WARN', ...a),
  error: (...a) => write('ERROR', ...a),
  debug: (...a) => write('DEBUG', ...a),
};
