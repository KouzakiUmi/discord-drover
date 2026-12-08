'use strict';

// Integration test against a running local Mihomo mixed port. All destinations
// are local echo servers. Run with --long to cross Drover's old 30-second limit.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const { once } = require('events');
const { setTimeout: delay } = require('timers/promises');
const { attach } = require('./relay.cjs');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drover-voice-'));
  const ini = path.join(dir, 'drover.ini');
  const sockets = [];
  const connections = [];
  async function socket() {
    const s = dgram.createSocket('udp4');
    sockets.push(s);
    s.bind(0, '127.0.0.1');
    await once(s, 'listening');
    return s;
  }
  const targets = [];
  const create = (id, options) => {
    const target = { ...options, setUdpEndpoint(ip, port) { this.address = ip; this.port = port; }, destroy() {} };
    targets.push(target);
    return target;
  };
  const engine = { createVoiceConnectionWithOptions: create, createOwnStreamConnectionWithOptions: create };
  const ssrc = 123456;
  const discovery = Buffer.alloc(74);
  discovery.writeUInt32BE(0x00010046);
  discovery.writeUInt32BE(ssrc, 4);
  async function exchange(client, port, packet, tag) {
    const reply = once(client, 'message', { signal: AbortSignal.timeout(4500) });
    client.send(packet, port, '127.0.0.1');
    const [message, sender] = await reply;
    assert.deepEqual(message, Buffer.concat([Buffer.from([tag]), packet]));
    assert.equal(sender.port, port);
  }
  try {
    fs.writeFileSync(ini, '[drover]\nproxy=http://127.0.0.1:7890\n');
    attach(engine, ini);
    assert.equal(engine.createVoiceConnectionWithOptions, create);
    fs.appendFileSync(ini, 'udp_proxy=socks5://127.0.0.1:' + (process.env.DROVER_TEST_PORT || '7890') + '\n');
    attach(engine, ini);
    const peers = [await socket(), await socket()];
    const echo = [await socket(), await socket()];
    const observed = [[], []];
    let heldReplies = null;
    echo.forEach((s, i) => s.on('message', (buf, peer) => {
      observed[i].push(peer.port);
      const reply = () => s.send(Buffer.concat([Buffer.from([i]), buf]), peer.port, peer.address);
      if (heldReplies && i === 0) heldReplies.push(reply);
      else reply();
    }));
    for (const [index, factory] of [engine.createVoiceConnectionWithOptions, engine.createOwnStreamConnectionWithOptions].entries()) {
      const options = { address: '127.0.0.1', port: echo[index].address().port, ssrc };
      const conn = factory('test', options, () => {});
      connections.push(conn);
      assert.notEqual(targets[index].port, options.port);
      await exchange(peers[index], conn.port, discovery, index);
    }
    const c = connections[0];
    const firstPort = c.port;
    await exchange(peers[0], firstPort, Buffer.alloc(1200, 0x41), 0);
    await exchange(peers[0], firstPort, Buffer.alloc(32, 7), 0);
    c.setUdpEndpoint('127.0.0.1', echo[1].address().port);
    assert.equal(c.port, firstPort);
    await exchange(peers[0], firstPort, Buffer.alloc(88, 3), 1);
    c.setUdpEndpoint(null, 0);
    assert.equal(c.address, null);
    const rebound = await socket();
    // Keep old replies in flight until the replacement has sent its discovery.
    // Return the replies out of order and check the exact native recipient.
    heldReplies = [];
    const oldReplies = [], newReplies = [];
    const recordOld = data => oldReplies.push(data[1]);
    const recordNew = data => newReplies.push(data[1]);
    peers[0].on('message', recordOld);
    rebound.on('message', recordNew);
    async function sendAndObserve(client, data) {
      const arrived = once(echo[0], 'message', { signal: AbortSignal.timeout(2500) });
      client.send(data, firstPort, '127.0.0.1');
      await arrived;
    }
    await sendAndObserve(peers[0], Buffer.from([11]));
    await sendAndObserve(rebound, discovery);
    await sendAndObserve(peers[0], Buffer.from([12]));
    await sendAndObserve(rebound, Buffer.from([13]));
    for (const index of [3, 2, 1, 0]) heldReplies[index]();
    heldReplies = null;
    for (let n = 0; n < 100 && oldReplies.length + newReplies.length < 4; n++) await delay(10);
    assert.deepEqual(oldReplies.sort(), [11, 12]);
    assert.deepEqual(newReplies.sort(), [0, 13]);
    peers[0].off('message', recordOld);
    rebound.off('message', recordNew);
    await exchange(rebound, firstPort, Buffer.alloc(256), 0);
    if (process.argv.includes('--long')) {
      await delay(32000);
      const before = observed[0].length;
      // Ordinary traffic from a retired port must not revive its association.
      peers[0].send(Buffer.from([23]), firstPort, '127.0.0.1');
      await exchange(rebound, firstPort, Buffer.alloc(32, 7), 0);
      await delay(100);
      assert.equal(observed[0].length, before + 1);
    }
    await exchange(peers[1], connections[1].port, Buffer.alloc(100), 1);
    assert.equal(new Set(observed[0]).size, 2);
    connections[0].destroy();
    await exchange(peers[1], connections[1].port, Buffer.alloc(76), 1);
    console.log('PASS: optional config, discovery, two-way media, independent stream, retarget, clear, overlapping ports and reordered replies, destroy'
      + (process.argv.includes('--long') ? ', old port retired and survivor working after 32s idle' : ''));
  } finally {
    for (const c of connections) c.destroy();
    for (const s of sockets) s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
