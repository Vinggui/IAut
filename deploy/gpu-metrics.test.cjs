'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer, parseGPUs } = require('./gpu-metrics.cjs');

test('parses both GPU memory readings and rejects unavailable values', () => {
  const rows = parseGPUs('GPU-one, NVIDIA RTX 3060, 1234, 12288\nGPU-two, NVIDIA GTX 1070, 512, 8192\n');
  assert.equal(rows[1].usedMiB, 512);
  assert.equal(rows[0].totalMiB, 12288);
  for (const bad of ['', 'GPU-one, GPU, N/A, 8192', 'GPU-one, GPU, 9000, 8192', 'GPU-one, GPU, -1, 8192']) {
    assert.throws(() => parseGPUs(bad));
  }
});

test('collector returns real readings or explicit unavailability without exposing commands', async (t) => {
  let fails = false;
  let queries = 0;
  const server = createServer(async (command, args) => {
    queries++;
    assert.equal(command, 'nvidia-smi');
    assert.equal(args[0], '--query-gpu=uuid,name,memory.used,memory.total');
    if (fails) throw new Error('test failure');
    return { stdout: 'GPU-one, GPU, 128, 8192' };
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/metrics`;
  for (let i = 0; i < 3; i++) {
    const health = await fetch(url.replace('/metrics', '/health'));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });
  }
  assert.equal(queries, 0, 'health checks must not query GPU memory');
  const response = await fetch(url);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).gpus[0].usedMiB, 128);
  assert.equal(queries, 1);
  fails = true;
  assert.equal((await fetch(url)).status, 503);
  assert.equal((await fetch(url + '?command=anything')).status, 404);
  assert.equal(queries, 2, 'only explicit metrics requests may query GPU memory');
});
