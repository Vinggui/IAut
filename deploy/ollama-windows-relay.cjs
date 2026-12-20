'use strict';

const net = require('node:net');

const server = net.createServer((client) => {
  const upstream = net.createConnection({ host: '127.0.0.1', port: 11434 });
  client.on('error', () => upstream.destroy());
  upstream.on('error', (error) => {
    console.error('Cannot connect to Windows Ollama:', error.message);
    client.destroy();
  });
  client.pipe(upstream);
  upstream.pipe(client);
});

server.on('error', (error) => {
  console.error('Cannot start Ollama relay:', error.message);
  process.exitCode = 1;
});

server.listen(11435, 'host.docker.internal', () => {
  console.log('Ollama relay listening on Docker host gateway port 11435');
});
