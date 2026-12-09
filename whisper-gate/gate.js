// On-demand gate for the faster-whisper container.
//
// Listens where the bot expects Whisper, starts the real container when a request
// arrives, proxies the request, and stops the container again after it has been
// idle for a while. Only talks to the Docker API for ONE container (start, stop,
// inspect). No dependencies.

import http from 'node:http';

const LISTEN_PORT = Number(process.env.GATE_PORT || 8000);
const CONTAINER = process.env.WHISPER_CONTAINER || 'vdc-meeting-bot-whisper-1';
const UPSTREAM_HOST = process.env.WHISPER_HOST || 'whisper';
const UPSTREAM_PORT = Number(process.env.WHISPER_PORT || 8000);
const IDLE_MS = Number(process.env.IDLE_SECONDS || 600) * 1000;
const START_TIMEOUT_MS = Number(process.env.START_TIMEOUT_SECONDS || 180) * 1000;
const DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

function docker(method, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({socketPath: DOCKER_SOCKET, method, path, timeout: 30_000}, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({status: res.statusCode, body: Buffer.concat(chunks).toString()}));
    });
    req.on('timeout', () => req.destroy(new Error('docker api timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function isRunning() {
  const res = await docker('GET', `/containers/${CONTAINER}/json`);
  if (res.status !== 200) throw new Error(`inspect ${CONTAINER}: ${res.status} ${res.body.slice(0, 200)}`);
  return Boolean(JSON.parse(res.body).State?.Running);
}

function probeHealth() {
  return new Promise((resolve) => {
    const req = http.get({host: UPSTREAM_HOST, port: UPSTREAM_PORT, path: '/health', timeout: 2000}, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

let activeRequests = 0;
let lastActivity = Date.now();
let starting = null;

async function startAndWait() {
  const t0 = Date.now();
  if (!(await isRunning())) {
    log('starting', CONTAINER);
    const res = await docker('POST', `/containers/${CONTAINER}/start`);
    if (![204, 304].includes(res.status)) throw new Error(`start ${CONTAINER}: ${res.status} ${res.body.slice(0, 200)}`);
  }
  while (Date.now() - t0 < START_TIMEOUT_MS) {
    if (await probeHealth()) {
      log(`${CONTAINER} ready in ${Date.now() - t0}ms`);
      return;
    }
    await sleep(500);
  }
  throw new Error(`${CONTAINER} not healthy after ${START_TIMEOUT_MS / 1000}s`);
}

function ensureUp() {
  if (!starting) {
    starting = startAndWait().finally(() => {
      starting = null;
    });
  }
  return starting;
}

async function stopIfIdle() {
  if (activeRequests > 0 || starting) return;
  if (Date.now() - lastActivity < IDLE_MS) return;
  try {
    if (await isRunning()) {
      log('idle, stopping', CONTAINER);
      await docker('POST', `/containers/${CONTAINER}/stop?t=10`);
    }
  } catch (err) {
    log('idle stop failed:', err.message);
  }
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/gate-health') {
    res.writeHead(200, {'content-type': 'text/plain'});
    res.end('ok\n');
    return;
  }

  activeRequests += 1;
  lastActivity = Date.now();
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    activeRequests -= 1;
    lastActivity = Date.now();
  };
  res.on('close', done);

  try {
    await ensureUp();
  } catch (err) {
    log('start failed:', err.message);
    if (!res.headersSent) res.writeHead(503, {'content-type': 'text/plain'});
    res.end('Whisper could not be started\n');
    return;
  }

  const upstream = http.request(
    {host: UPSTREAM_HOST, port: UPSTREAM_PORT, method: req.method, path: req.url, headers: req.headers},
    (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    },
  );
  upstream.on('error', (err) => {
    log('upstream error:', err.message);
    if (!res.headersSent) res.writeHead(502, {'content-type': 'text/plain'});
    res.end('Whisper request failed\n');
  });
  req.pipe(upstream);
});

// Long uploads/transcriptions: no overall request timeout.
server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.keepAliveTimeout = 5_000;

server.listen(LISTEN_PORT, '0.0.0.0', async () => {
  log(`whisper gate on :${LISTEN_PORT} -> ${CONTAINER} (idle stop after ${IDLE_MS / 1000}s)`);
  // Start from a stopped state so the container only runs while it is needed.
  try {
    if (await isRunning()) {
      log('stopping', CONTAINER, 'on startup (on-demand mode)');
      await docker('POST', `/containers/${CONTAINER}/stop?t=10`);
    }
  } catch (err) {
    log('startup check failed:', err.message);
  }
});

setInterval(stopIfIdle, 30_000).unref();

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
