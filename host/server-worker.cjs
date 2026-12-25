const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

process.on('disconnect', () => process.exit());
import(pathToFileURL(join(process.cwd(), 'server.mjs')).href).then(
  () => process.send({ ready: true }),
  (error) => {
    // Keep IPC open until the parent receives the startup error and stops us.
    process.once('message', () => {});
    process.send({ startupError: error.code || 'START_FAILED' });
  }
);
