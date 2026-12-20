'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { test } = require('node:test');

function upstreamServer() {
  return net.createServer((socket) => {
    socket.on('data', (data) => socket.end(data));
  });
}

async function listen(server) {
  server.listen(11434, '127.0.0.1');
  await once(server, 'listening');
}

function exchange(value) {
  return new Promise((resolve, reject) => {
    let response = '';
    const socket = net.createConnection(11435, '127.0.0.2', () => socket.write(value));
    socket.on('data', (data) => { response += data; });
    socket.on('end', () => resolve(response));
    socket.on('error', reject);
  });
}

test('relays concurrent connections and recovers when Ollama is unavailable', { timeout: 10000 }, async (t) => {
  let upstream = upstreamServer();
  await listen(upstream);
  const relay = spawn(process.execPath, [path.join(__dirname, 'ollama-windows-relay.cjs')]);
  t.after(() => {
    relay.kill();
    upstream.close();
  });
  const [output] = await once(relay.stdout, 'data');
  assert.match(output.toString(), /listening/);
  assert.deepEqual(await Promise.all(['one', 'two'].map(exchange)), ['one', 'two']);

  await new Promise((resolve) => upstream.close(resolve));
  const unavailable = await exchange('offline').catch((error) => {
    if (error.code === 'ECONNRESET') return '';
    throw error;
  });
  assert.equal(unavailable, '');
  assert.equal(relay.exitCode, null);

  upstream = upstreamServer();
  await listen(upstream);
  assert.equal(await exchange('back'), 'back');
});
