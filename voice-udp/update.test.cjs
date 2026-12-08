'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepare } = require('./launch.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drover-update-'));
const state = path.join(root, 'install-state', 'app.toml');
const backup = path.join(root, 'backup.ini');
const ini = '[drover]\r\nproxy = http://127.0.0.1:7890\r\n';
const entry = 'VoiceEngine.createVoiceConnectionWithOptions; VoiceEngine.setUdpEndpoint; VoiceEngine.createOwnStreamConnectionWithOptions;\nmodule.exports = VoiceEngine;\n';
function app(version) {
  const folder = path.join(root, 'app-' + version);
  const voice = path.join(folder, 'modules', 'discord_voice-1', 'discord_voice');
  fs.mkdirSync(voice, {recursive: true});
  for (const f of ['Discord.exe', 'version.dll']) fs.writeFileSync(path.join(folder, f), '');
  fs.writeFileSync(path.join(voice, 'discord_voice.node'), '');
  fs.writeFileSync(path.join(voice, 'index.js'), entry);
  return voice;
}
try {
  fs.writeFileSync(backup, ini);
  fs.mkdirSync(path.dirname(state));
  const first = app('1.0.9271');
  fs.writeFileSync(state, 'next = "1.0.9271"\n');
  assert.equal(prepare(root, backup), 3);
  assert.equal(prepare(root, backup), 0);
  const second = app('1.0.9272');
  fs.writeFileSync(state, 'next = "1.0.9272"\n');
  assert.equal(prepare(root, backup), 3);
  const src = path.join(second, 'index.js');
  const dst = path.join(second, 'drover-voice-udp.cjs');
  const installed = fs.readFileSync(src);
  assert.deepEqual(installed, fs.readFileSync(path.join(first, 'index.js')));
  assert.deepEqual(fs.readFileSync(dst), fs.readFileSync(path.join(__dirname, 'relay.cjs')));
  assert.match(fs.readFileSync(path.join(root, 'app-1.0.9272', 'drover.ini'), 'utf8'), /proxy = http:\/\/127\.0\.0\.1:7890/);
  fs.writeFileSync(src, entry);
  fs.unlinkSync(dst);
  assert.equal(prepare(root, backup), 2);
  assert.deepEqual(fs.readFileSync(src), installed);
  assert.equal(prepare(root, backup), 0);
  fs.writeFileSync(src, 'module.exports = differentVoiceEngine;');
  assert.throws(() => prepare(root, backup), /Unsupported voice module/);
  assert.equal(fs.readFileSync(src, 'utf8'), 'module.exports = differentVoiceEngine;');
  fs.writeFileSync(state, 'next = "1.0.9273"');
  assert.throws(() => prepare(root, backup), /update is incomplete/);
  console.log('PASS: active version selection, update rollover, missing ini, module replacement, repeat launch, incompatible and incomplete updates');
} finally {
  fs.rmSync(root, {recursive: true, force: true});
}
