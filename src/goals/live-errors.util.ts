// Which log lines of a live site are the same error, and which errors deserve a bug. No database access here.

export type Route = { method: string; path: string };
export type ErrorGroup = { count: number; lines: string[] };

/** Stands for the overflow of one hour in `live_error_groups`. Never a real fingerprint. */
export const MANY = '*many*';

/** Lines that are never a bug: health checks, robots, closed connections, and the tail of a longer error. */
const NOISE: RegExp[] = [
  /\/(health|healthz|health-check|ready|readiness|liveness|ping|metrics)\b/i,
  /robots\.txt|favicon|\.php\b|wp-(admin|login)|bot\/\d|crawler|spider/i,
  /ECONNRESET|ECONNABORTED|EPIPE|broken pipe|socket hang up|request aborted/i,
  /client (disconnected|closed)|connection (reset|closed) by (peer|client)/i,
  // Indented and stack lines arrive as lines of their own from the container log.
  /^(\s|at |File "|Traceback |[{}\]]|\[$)/,
];

const ANSI = /\u001b\[[0-9;]*m/g;
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ROUTE = /\b(GET|POST|PUT|PATCH|DELETE) (\/[^\s"?#]*)(\?[^\s"]*)?( HTTP\/[\d.]+)?"?/;
const QUOTED = /(?<![A-Za-z])(["'`])(?:(?!\1)[^\n])*\1(?![A-Za-z])/g;

const firstLine = (line: string) => line.replace(ANSI, '').split(/\r?\n/)[0];

/** The path with every part that holds a number (an id) replaced. */
const shapeOfPath = (path: string) =>
  path.replace(/\/(?!v\d+(?=\/|$))[^/]*\d[^/]*/g, '/:id');

/**
 * Takes secrets and customer data out of a log line.
 * ponytail: known shapes only; a name written in plain words stays. Upgrade: structured logging in the apps.
 */
export function clean(text: string): string {
  return text
    .replace(ANSI, '')
    .replace(/\b(?:asv|amt|act|aob|aap)_[\w-]{8,}|\beyJ[\w-]{8,}\.[\w-]+\.[\w-]+|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '***')
    .replace(/\bBearer\s+[\w.+/=-]{8,}/gi, 'Bearer ***')
    .replace(/\b(password|passwd|secret|token|api[_-]?key|authorization)(\s*[=:]\s*)[^\s,;&"']+/gi, '$1$2***')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"']+/gi, '(link)')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '(email)')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '(address)')
    .replace(/\?[^\s"]*=[^\s"]*/g, '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '(id)')
    .replace(/\)=\([^)]*\)/g, ')=(…)')
    .replace(QUOTED, '…')
    .replace(/(?<![:\w])\d[\d -]{5,}\d(?![:\w])/g, '(number)');
}

export function routeOf(line: string): Route | null {
  const found = ROUTE.exec(firstLine(line));
  return found && { method: found[1], path: shapeOfPath(found[2]) };
}

/** What the line says, without time, process, level, route, ids or values. */
function messageOf(line: string): string {
  const text = firstLine(line)
    .replace(/^\[Nest\][^[]*?\b(ERROR|FATAL)\s+\[([^\]]*)\]\s*/, '$2: ')
    .replace(/^\d{4}-\d\d-\d\d[T ][\d:.,]+(Z|[+-]\d\d:?\d\d)?\s*/, '')
    .replace(/^(ERROR|CRITICAL|FATAL|WARNING|INFO)\b:?\s*/, '')
    // An access line: who called is not part of the error, the answer is.
    .replace(/^.*?"(?:GET|POST|PUT|PATCH|DELETE) \/.*?" (\d{3}) /, '');
  return clean(text)
    .replace(/\((email|address|link|id|number)\)/g, '…')
    .replace(/(?<=\s|^)\/\S+/g, (path) => shapeOfPath(path))
    .replace(/(?<!:)\b[\w-]*\d[\w-]*\b/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The first stack line that is the project's own code. */
export function ownFrame(line: string): string | null {
  const frame = line
    .replace(ANSI, '')
    .split(/\r?\n/)
    .slice(1)
    .find((row) => /^\s*(at |File ")/.test(row) && !/node_modules|node:|site-packages|[\\/]lib[\\/]python/.test(row));
  return frame?.trim() ?? null;
}

export function fingerprint(line: string): string {
  const route = routeOf(line);
  const frame = ownFrame(line)?.replace(/:\d+/g, '');
  return [route && `${route.method} ${route.path}`, messageOf(line), frame].filter(Boolean).join(' | ').slice(0, 500);
}

export function titleOf(line: string): string {
  const route = routeOf(line);
  const message = messageOf(line).replace(ROUTE, '').trim();
  const verb = !route ? '' : route.method === 'GET' ? 'Opening' : route.method === 'DELETE' ? 'Deleting on' : 'Sending data to';
  const start = route ? `${verb} ${route.path} fails` : 'Server error';
  const title = message ? `${start}: ${message}` : start;
  return title.length > 120 ? `${title.slice(0, 119)}…` : title;
}

export function writesData(line: string): boolean {
  return WRITES.has(routeOf(line)?.method ?? '');
}

/** A 5xx answer on a route that writes. */
function failedWrite(line: string): boolean {
  const text = firstLine(line);
  const found = ROUTE.exec(text);
  if (!found || !WRITES.has(found[1])) return false;
  return /(\s|status(Code)?["=: ]+)5\d\d(?!\d| ?(ms|s|bytes|kb)\b)/i.test(text.slice(found.index + found[0].length));
}

export function worthABug(group: ErrorGroup): boolean {
  return group.count >= 3 || group.lines.some(failedWrite);
}

export function isNoise(line: string): boolean {
  const text = line.replace(ANSI, '');
  return NOISE.some((rule) => rule.test(firstLine(text)));
}

if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const nest = (rest: string, at = '12/30/2026, 10:00:01 AM') => `[Nest] 1  - ${at}   ERROR ${rest}`;
  // The formats our services write, with invented values.
  const lines = [
    nest(`[ExceptionsHandler] Cannot read properties of undefined (reading 'name')`),
    `\u001b[31m[Nest] 7  - \u001b[39m12/31/2026, 4:12:09 PM \u001b[31m  ERROR\u001b[39m \u001b[38;5;3m[ExceptionsHandler] \u001b[39m\u001b[31mCannot read properties of undefined (reading 'title')\u001b[39m`,
    nest('[BoardCycleSchedulerService] Board cycle auto-advance tick failed'),
    '    at OrdersService.create (/app/dist/orders/orders.service.js:42:17)',
    'QueryFailedError: duplicate key value violates unique constraint "users_email_key" for ana.souza@example.com',
    '  detail: Key (email)=(ana.souza@example.com) already exists. error',
    'INFO:     10.0.1.7:51234 - "POST /orders/8841/pay?card=4111111111111111 HTTP/1.1" 500 Internal Server Error',
    'INFO:     10.0.1.9:40022 - "GET /orders/17 HTTP/1.1" 500 Internal Server Error',
    'INFO:     127.0.0.1:33000 - "GET /health HTTP/1.1" 503 Service Unavailable',
    'INFO:     66.249.66.1:1234 - "GET /robots.txt HTTP/1.1" 500 Internal Server Error',
    'Error: read ECONNRESET',
    'ERROR:    Exception in ASGI application',
    '2026-12-30T13:00:02.123456Z ERROR observer_server::ingest: insert failed error=pool timed out after 30000ms',
    '[sdk-test] ingest seq=12 failed: HTTP Error 502: Bad Gateway',
    "TypeError: total is not a function\n    at Layer.handle (/app/node_modules/express/lib/router/layer.js:95:5)\n    at CartService.total (/app/dist/cart/cart.service.js:10:5)\n    at async CartController.get (/app/dist/cart/cart.controller.js:31:20)",
  ];

  assert.equal(fingerprint(lines[0]), fingerprint(lines[1]), 'colour, time, process and quoted value do not split a group');
  assert.notEqual(fingerprint(lines[0]), fingerprint(lines[2]));
  assert.equal(
    fingerprint(lines[6]),
    fingerprint('INFO:     10.9.9.9:1 - "POST /orders/12/pay HTTP/1.1" 500 Internal Server Error'),
    'ids and addresses do not split a group',
  );
  assert.notEqual(fingerprint(lines[6]), fingerprint(lines[7]));
  assert.match(fingerprint(lines[14]), /cart\.service\.js/, 'first stack line of our own code');
  assert.doesNotMatch(fingerprint(lines[14]), /node_modules|layer\.js/);
  assert.equal(ownFrame(lines[14]), 'at CartService.total (/app/dist/cart/cart.service.js:10:5)');

  assert.deepEqual(
    lines.map(isNoise),
    [false, false, false, true, false, true, false, false, true, true, true, false, false, false, false],
  );

  assert.deepEqual(routeOf(lines[6]), { method: 'POST', path: '/orders/:id/pay' });
  assert.equal(worthABug({ count: 1, lines: [lines[6]] }), true, '5xx on a write, once');
  assert.equal(worthABug({ count: 2, lines: [lines[7]] }), false, '5xx on a read, twice');
  assert.equal(worthABug({ count: 3, lines: [lines[7]] }), true);
  assert.equal(worthABug({ count: 2, lines: [lines[0]] }), false);
  assert.equal(worthABug({ count: 1, lines: ['"POST /x HTTP/1.1" 404 Not Found in 512 ms'] }), false);

  assert.equal(titleOf(lines[6]), 'Sending data to /orders/:id/pay fails: Internal Server Error');
  assert.equal(titleOf(lines[0]), 'Server error: ExceptionsHandler: Cannot read properties of undefined (reading …)');
  for (const line of lines) {
    for (const text of [clean(line), titleOf(line)]) {
      assert.doesNotMatch(text, /ana\.souza|4111|10\.0\.1|66\.249|\u001b/, text);
    }
  }
  assert.doesNotMatch(
    clean("login failed password=hunter22 Bearer abc123.def456ghi amt_abcdefghij1234567890 name 'Ana Souza'"),
    /hunter22|abc123|amt_abc|Ana Souza/,
  );
  console.log('live errors: ok');
}
