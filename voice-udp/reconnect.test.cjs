'use strict';

const assert = require('node:assert/strict');
const net = require('node:net');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { attach } = require('./relay.cjs');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drover-reconnect-'));
  const udp = dgram.createSocket('udp4');
  const native = dgram.createSocket('udp4');
  const controls = new Set();
  let attempts = 0, sent = 0, connection;
  const proxy = net.createServer(socket => {
    controls.add(socket);
    socket.on('close', () => controls.delete(socket));
    socket.on('error', () => {});
    const attempt = ++attempts;
    socket.once('data', () => {
      if (attempt === 1) return socket.end(Buffer.from([5, 255]));
      socket.write(Buffer.from([5, 0]));
      socket.once('data', () => {
        const port = udp.address().port;
        socket.write(Buffer.from([5, 0, 0, 1]));
        setImmediate(() => socket.write(Buffer.from([0, 0, 0, 0, port >> 8, port & 255])));
      });
    });
  });
  try {
    udp.bind(0, '127.0.0.1');
    await once(udp, 'listening');
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const ini = path.join(dir, 'drover.ini');
    fs.writeFileSync(ini, '[drover]\nudp_proxy=socks5://127.0.0.1:' + proxy.address().port);
    const engine = { createVoiceConnectionWithOptions: (id, options) => ({
      ...options, destroy() {}, setUdpEndpoint() {},
    }) };
    attach(engine, ini);
    connection = engine.createVoiceConnectionWithOptions('test', { address: '2001:db8::a', port: 19309, ssrc: 4 });
    udp.on('message', (frame, peer) => {
      assert.deepEqual(frame.subarray(0, 22), Buffer.from('0000000420010db800000000000000000000000a4b6d','hex'));
      const wrong = Buffer.from(frame);
      wrong[19] ^= 1;
      udp.send(wrong, peer.port, peer.address);
      udp.send(frame, peer.port, peer.address);
      sent++;
    });
    const received = [];
    native.on('message', msg => received.push(msg));
    const discovery = Buffer.alloc(74);
    discovery.writeUInt32BE(0x00010046); discovery.writeUInt32BE(4, 4);
    let reply = once(native, 'message', { signal: AbortSignal.timeout(4000) });
    native.send(discovery, connection.port, connection.address);
    assert.deepEqual((await reply)[0], discovery);
    assert.equal(attempts, 2);
    for (const socket of controls) socket.destroy();
    await delay(700);
    const media = Buffer.alloc(128, 3);
    reply = once(native, 'message', { signal: AbortSignal.timeout(4000) });
    native.send(media, connection.port, connection.address);
    assert.deepEqual((await reply)[0], media);
    await delay(80);
    assert.deepEqual(received, [discovery, media]);
    assert.equal(attempts, 3);
    assert.equal(sent, 2);
    console.log('PASS: rejected handshake, fragmented reply, IPv6 voice address, relay source filter, control-channel recovery');
  } finally {
    connection?.destroy();
    for (const socket of controls) socket.destroy();
    proxy.close(); udp.close(); native.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
