// Drover voice UDP extension
'use strict';

const dgram = require('dgram');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const loopback = '127.0.0.1';
// A native ping can be outstanding for five seconds during fastUdpReconnect.
const handoffIdleMs = 15000;
const maxNativePorts = 8;

function readProxy(ini) {
  let section = '';
  for (const line of ini.split(/\r?\n/)) {
    const group = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (group) section = group[1].trim().toLowerCase();
    const key = /^\s*udp_proxy\s*=\s*(.*?)\s*$/i.exec(line);
    if (section !== 'drover' || !key) continue;
    if (!key[1]) return null;
    const url = new URL(key[1]);
    if (url.protocol !== 'socks5:' || !net.isIPv4(url.hostname) ||
        !url.hostname.startsWith('127.') || !Number(url.port) || url.username ||
        url.password || url.pathname || url.search || url.hash) {
      throw new Error('Drover udp_proxy requires socks5://127.x.x.x:port');
    }
    return { host: url.hostname, port: Number(url.port) };
  }
  return null;
}

// Discord supplies the media IP itself. Preserve the exact IP/port on the wire.
function destinationHeader(address, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid voice port');
  let bytes;
  const family = net.isIP(address);
  if (family === 4) {
    bytes = Buffer.from(address.split('.').map(Number));
  } else if (family === 6 && !address.includes('%')) {
    const canonical = new URL('http://[' + address + ']').hostname.slice(1, -1);
    const [left, right = ''] = canonical.split('::');
    const prefix = left ? left.split(':') : [];
    const suffix = right ? right.split(':') : [];
    const words = [...prefix, ...Array(8 - prefix.length - suffix.length).fill('0'), ...suffix];
    bytes = Buffer.alloc(16);
    words.forEach((word, index) => bytes.writeUInt16BE(parseInt(word, 16), 2 * index));
  } else {
    throw new Error('Invalid Discord voice IP');
  }
  const result = Buffer.alloc(6 + bytes.length);
  result[3] = family === 4 ? 1 : 4;
  bytes.copy(result, 4);
  result.writeUInt16BE(port, result.length - 2);
  return result;
}

// The voice constructor needs its UDP port synchronously. Use a literal-only
// lookup so dgram binds the kernel-assigned port before bind() returns.
function bindLocal() {
  const socket = dgram.createSocket({
    type: 'udp4',
    lookup(address, options, done) {
      if (!net.isIPv4(address)) return done(new Error('Expected a numeric IPv4 address'));
      done(null, address, 4);
    },
  });
  try {
    socket.bind(0, loopback);
    socket.address();
    return socket;
  } catch (error) {
    socket.on('error', () => {});
    socket.close();
    throw error;
  }
}

class VoiceRelay {
  constructor(proxy, address, port, ssrc) {
    this.proxy = proxy;
    this.header = address ? destinationHeader(address, port) : null;
    this.initialHeader = this.header;
    this.ssrc = ssrc;
    this.front = bindLocal();
    this.port = this.front.address().port;
    this.peers = new Map();
    this.front.on('error', () => this.close());
    this.front.on('message', (data, sender) => this.fromVoice(data, sender));
  }

  fromVoice(data, sender) {
    if (!this.header || sender.address !== loopback) return;
    const discovery = data.length === 74 && data.readUInt32BE(0) === 0x00010046 &&
      (this.ssrc == null || data.readUInt32BE(4) === (this.ssrc >>> 0));
    let peer = this.peers.get(sender.port);
    if (!peer) {
      if (!discovery) return;
      if (this.peers.size >= maxNativePorts) this.pruneIdle();
      if (this.peers.size >= maxNativePorts) return;
      peer = new NativePeer(this, sender.port);
      this.peers.set(sender.port, peer);
      if (this.peers.size > 1 && !this.sweep) {
        this.sweep = setInterval(() => this.pruneIdle(), handoffIdleMs);
      }
    }
    peer.send(data, discovery);
  }

  pruneIdle() {
    const cutoff = performance.now() - handoffIdleMs;
    let newest;
    for (const peer of this.peers.values()) {
      if (!newest || peer.lastSend >= newest.lastSend) newest = peer;
    }
    for (const [port, peer] of this.peers) {
      if (peer === newest || peer.lastSend > cutoff) continue;
      peer.close();
      this.peers.delete(port);
    }
    if (this.peers.size <= 1) {
      clearInterval(this.sweep);
      this.sweep = null;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.sweep);
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
    this.front.close();
  }
}

// Each native UDP socket gets its own return path, even for identical
// payloads and replies that arrive after the next socket starts discovery.
class NativePeer {
  constructor(relay, port) {
    this.relay = relay;
    this.port = port;
    this.backoff = 250;
    this.lastSend = performance.now();
  }

  send(data, discovery) {
    this.lastSend = performance.now();
    if (this.association?.ready) {
      this.sendPayload(data);
    } else {
      if (discovery) this.pendingDiscovery = data;
      if (!this.association && !this.retry) this.associate();
    }
  }

  sendPayload(data) {
    const a = this.association;
    a.udp.send([this.relay.header, data], error => { if (error) this.disconnected(a); });
  }

  associate() {
    const tcp = net.createConnection(this.relay.proxy);
    const a = this.association = { tcp, udp: null, ready: false };
    let stage = 'method';
    let reply = Buffer.alloc(0);
    const fail = () => this.disconnected(a);
    a.deadline = setTimeout(fail, 5000);
    tcp.once('connect', () => tcp.write(Buffer.from([5, 1, 0])));
    tcp.on('error', fail);
    tcp.once('close', fail);
    tcp.on('data', chunk => {
      if (a !== this.association || stage === 'done') return;
      reply = Buffer.concat([reply, chunk]);
      if (reply.length > 512) return fail();
      if (stage === 'method') {
        if (reply.length < 2) return;
        if (reply[0] !== 5 || reply[1] !== 0) return fail();
        reply = reply.subarray(2);
        stage = 'associate';
        tcp.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0]));
      }
      if (reply.length < 4) return;
      if (reply[0] !== 5 || reply[1] !== 0 || reply[2] !== 0 || reply[3] !== 1) return fail();
      if (reply.length < 10) return;
      stage = 'done';
      let host = Array.from(reply.subarray(4, 8)).join('.');
      if (host === '0.0.0.0') host = this.relay.proxy.host;
      const port = reply.readUInt16BE(8);
      if (!host.startsWith('127.') || !port) return fail();
      try {
        a.udp = bindLocal();
        a.udp.on('error', fail);
        a.udp.on('message', data => {
          const header = this.relay.header;
          if (this.association !== a || !a.ready || !header ||
              data.length < header.length || !data.subarray(0, header.length).equals(header)) return;
          this.relay.front.send(data.subarray(header.length), this.port, loopback, () => {});
        });
        // Connected UDP accepts replies only from the negotiated relay.
        a.udp.connect(port, host, () => {
          if (this.association !== a) return;
          clearTimeout(a.deadline);
          a.ready = true;
          this.backoff = 250;
          if (this.pendingDiscovery) this.sendPayload(this.pendingDiscovery);
          this.pendingDiscovery = null;
        });
      } catch { fail(); }
    });
  }

  releaseAssociation() {
    const a = this.association;
    this.association = null;
    if (!a) return;
    clearTimeout(a.deadline);
    a.tcp.destroy();
    a.udp?.close();
  }

  disconnected(a) {
    if (a !== this.association) return;
    this.releaseAssociation();
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.closed) this.associate();
    }, this.backoff);
    this.backoff = Math.min(4000, this.backoff * 2);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.retry);
    this.releaseAssociation();
  }
}

function wrapFactory(create, proxy) {
  return function (userId, options, ...rest) {
    const relay = new VoiceRelay(proxy, options.address, options.port, options.ssrc);
    try {
      if (relay.header) {
        options = { ...options, address: loopback, port: relay.port };
      }
      const connection = create.call(this, userId, options, ...rest);
      const setEndpoint = connection.setUdpEndpoint.bind(connection);
      const destroy = connection.destroy.bind(connection);
      connection.setUdpEndpoint = (ip, port) => {
        // Keep the UDP association and its external port across SFU retargets.
        // Clearing an override restores the native connection's initial target.
        const next = ip ? destinationHeader(ip, port) : relay.initialHeader;
        const previous = relay.header;
        relay.header = next;
        try {
          const result = setEndpoint(ip ? loopback : ip, ip ? relay.port : port);
          if (!previous || !next || !previous.equals(next)) {
            for (const peer of relay.peers.values()) peer.pendingDiscovery = null;
          }
          return result;
        } catch (error) {
          relay.header = previous;
          throw error;
        }
      };
      connection.destroy = (...args) => {
        try { return destroy(...args); } finally { relay.close(); }
      };
      return connection;
    } catch (error) {
      relay.close();
      throw error;
    }
  };
}

function attach(engine, iniPath = path.join(path.dirname(process.execPath), 'drover.ini')) {
  let ini;
  try { ini = fs.readFileSync(iniPath, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const proxy = readProxy(ini);
  if (!proxy) return;
  for (const name of ['createVoiceConnectionWithOptions', 'createOwnStreamConnectionWithOptions']) {
    if (typeof engine[name] === 'function') engine[name] = wrapFactory(engine[name], proxy);
  }
}

module.exports = { attach };
