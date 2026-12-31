'use strict';
const http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const QUERY = 'uuid,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw,fan.speed';

// Readings a GPU does not support are null; only memory is required.
function optional(value) {
  const number = Number(value);
  return value && Number.isFinite(number) && number >= 0 ? number : null;
}

function parseGPUs(text) {
  const rows = text.trim().split(/\r?\n/).map((line) => {
    const fields = line.split(',').map((field) => field.trim());
    const [gpuId, name, used, total, usage, temperature, power, fan] = fields;
    const usedMiB = Number(used), totalMiB = Number(total);
    if (fields.length !== 8 || !gpuId || !name || !used || !total ||
        !Number.isSafeInteger(usedMiB) || !Number.isSafeInteger(totalMiB) ||
        usedMiB < 0 || totalMiB <= 0 || usedMiB > totalMiB) {
      throw new Error('NVIDIA returned unavailable or invalid memory readings');
    }
    return {
      gpuId, name, usedMiB, totalMiB,
      usagePercent: optional(usage), temperatureC: optional(temperature),
      powerW: optional(power), fanPercent: optional(fan),
    };
  });
  if (new Set(rows.map((row) => row.gpuId)).size !== rows.length || rows.length > 32) {
    throw new Error('NVIDIA returned duplicate or too many GPUs');
  }
  return rows;
}

function createServer(run = promisify(execFile)) {
  let pending;
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/health') {
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    try {
      if (!pending) {
        pending = run('nvidia-smi', [
          `--query-gpu=${QUERY}`, '--format=csv,noheader,nounits',
        ], { timeout: 1500, maxBuffer: 64 * 1024, env: { ...process.env, LC_ALL: 'C' } })
          .then(({ stdout }) => ({ gpus: parseGPUs(stdout) }))
          .finally(() => { pending = undefined; });
      }
      res.end(JSON.stringify(await pending));
    } catch (error) {
      console.error('GPU metrics unavailable:', error.message);
      res.writeHead(503).end(JSON.stringify({ error: 'NVIDIA GPU readings unavailable' }));
    }
  });
}

if (require.main === module) createServer().listen(9108, '0.0.0.0');
module.exports = { createServer, parseGPUs };
