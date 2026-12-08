'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const entryLine = "require('./drover-voice-udp.cjs').attach(module.exports); // Drover voice UDP";
const iniBlock = '; Drover voice UDP extension';
const read = file => fs.existsSync(file) ? fs.readFileSync(file) : null;

function replace(file, bytes) {
  if (bytes === null) { fs.unlinkSync(file); return; }
  const temporary = file + '.drover-' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function applyExtension(action, app, port = '7890', iniTemplate) {
  if (!['install', 'remove'].includes(action) || !app ||
      !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
    throw new Error('Usage: node setup.cjs install|remove <Discord app directory> [local SOCKS5 port]');
  }
  app = path.resolve(app);
  const modules = path.join(app, 'modules');
  const candidates = fs.readdirSync(modules).filter(n => /^discord_voice-\d+$/.test(n))
    .map(n => path.join(modules, n, 'discord_voice'))
    .filter(p => fs.existsSync(path.join(p, 'index.js')) && fs.existsSync(path.join(p, 'discord_voice.node')));
  if (candidates.length !== 1) throw new Error('Expected exactly one installed discord_voice module');
  const dir = candidates[0];
  const entry = path.join(dir, 'index.js');
  const addon = path.join(dir, 'drover-voice-udp.cjs');
  const ini = path.join(app, 'drover.ini');
  // Preserve exact pre-existing bytes, including original line endings and BOM.
  const original = new Map([addon, ini, entry].map(file => [file, read(file)]));
  let configBytes = original.get(ini);
  if (!configBytes && action === 'install' && iniTemplate && fs.existsSync(path.join(app, 'version.dll'))) {
    configBytes = read(iniTemplate);
  }
  if (!configBytes) throw new Error('Expected a Drover installation with drover.ini. Run the bundled Drover installer first.');
  const changes = new Map();
  let source = original.get(entry).toString('latin1');
  let config = configBytes.toString('latin1');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const iniEol = config.includes('\r\n') ? '\r\n' : '\n';
  const hook = eol + entryLine + eol;
  if (original.get(addon) && !original.get(addon).toString('utf8').startsWith('// Drover voice UDP extension\n') &&
      !original.get(addon).toString('utf8').startsWith('// Drover voice UDP extension\r\n')) {
    throw new Error('An unrelated file occupies the extension path');
  }
  if (action === 'install') {
    for (const name of ['createVoiceConnectionWithOptions', 'setUdpEndpoint', 'createOwnStreamConnectionWithOptions', 'module.exports = VoiceEngine;']) {
      if (!source.includes(name)) throw new Error('Unsupported voice module: missing ' + name);
    }
    changes.set(addon, fs.readFileSync(path.join(__dirname, 'relay.cjs')));
    const section = /^(?:\xef\xbb\xbf)?\s*\[drover\][^\S\r\n]*(?:\r?\n|$)/im.exec(config);
    if (!section) throw new Error('Missing [drover] section');
    const where = section.index + section[0].length;
    const sectionBody = config.slice(where).split(/^\s*\[/m)[0];
    const existing = /^\s*udp_proxy\s*=\s*(.*?)\s*$/im.exec(sectionBody);
    const url = 'socks5://127.0.0.1:' + port;
    if (existing && existing[1] !== url) throw new Error('An existing udp_proxy setting differs from ' + url);
    if (!existing) {
      const prefix = config.slice(0, where);
      if (!prefix.endsWith('\n')) throw new Error('Incomplete Drover config section');
      config = prefix + iniBlock + iniEol + 'udp_proxy = ' + url + iniEol + config.slice(where);
    }
    changes.set(ini, Buffer.from(config, 'latin1'));
    if (!source.includes(hook)) {
      if (source.includes(entryLine)) throw new Error('Unexpected existing extension entry');
      source += hook;
    }
    changes.set(entry, Buffer.from(source, 'latin1'));
  } else {
    if (source.includes(entryLine) && !source.includes(hook)) throw new Error('Unexpected extension entry');
    changes.set(entry, Buffer.from(source.replace(hook, ''), 'latin1'));
    config = config.replace(/^; Drover voice UDP extension\r?\nudp_proxy = socks5:\/\/127\.0\.0\.1:\d+\r?\n/m, '');
    changes.set(ini, Buffer.from(config, 'latin1'));
    changes.set(addon, null);
  }
  const done = [];
  try {
    for (const [file, bytes] of changes) {
      const before = original.get(file);
      if (before === bytes || before?.equals(bytes ?? Buffer.alloc(0)) && bytes !== null) continue;
      const now = read(file);
      if (!(before === now || before && now && before.equals(now))) throw new Error('File changed during setup: ' + file);
      replace(file, bytes);
      done.push(file);
    }
  } catch (error) {
    for (const file of done.reverse()) replace(file, original.get(file));
    throw error;
  }
  console.log(action + ' complete (' + done.length + ' files changed) in ' + app);
  return done.length;
}

module.exports = { applyExtension };
if (require.main === module) {
  try { applyExtension(...process.argv.slice(2, 5)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
