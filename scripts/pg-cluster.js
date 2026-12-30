// Boots a throwaway local PostgreSQL cluster and passes TypeORM connection options to fn.
// Windows uses the newest Program Files install; elsewhere initdb/pg_ctl come from PATH.
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:net');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

exports.withCluster = async function withCluster(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-'));
  const data = path.join(root, 'data');
  const pgRoot = path.join(process.env.ProgramFiles || '', 'PostgreSQL');
  const version =
    process.platform === 'win32' &&
    fs.existsSync(pgRoot) &&
    fs
      .readdirSync(pgRoot)
      .sort()
      .reverse()
      .find((v) => fs.existsSync(path.join(pgRoot, v, 'bin', 'initdb.exe')));
  const bin = version ? path.join(pgRoot, version, 'bin') : '';
  const pg = (tool, ...args) =>
    execFileSync(path.join(bin, tool), ['-D', data, ...args], {
      windowsHide: true,
      stdio: 'ignore',
    });
  const password = randomUUID();
  const pwFile = path.join(root, 'password');
  fs.writeFileSync(pwFile, password, { mode: 0o600 });
  try {
    pg('initdb', '-U', 'postgres', '-A', 'scram-sha-256', '--pwfile', pwFile, '-E', 'UTF8', '--no-locale');
    // Let the OS avoid ports reserved by Windows or occupied by other parallel pilots.
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    await once(probe, 'close');
    pg('pg_ctl', '-l', path.join(root, 'log'), '-o', '-h 127.0.0.1 -p ' + port, '-w', 'start');
    try {
      return await fn({
        type: 'postgres',
        host: '127.0.0.1',
        port,
        username: 'postgres',
        password,
        database: 'postgres',
      });
    } finally {
      pg('pg_ctl', '-m', 'fast', '-w', 'stop');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};
