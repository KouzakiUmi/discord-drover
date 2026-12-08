'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { applyExtension } = require('./setup.cjs');

function selectedApp(root) {
  const state = path.join(root, 'install-state', 'app.toml');
  let folder;
  if (fs.existsSync(state)) {
    const next = /^\s*next\s*=\s*"([0-9]+(?:\.[0-9]+){2,3})"\s*(?:#.*)?$/m.exec(fs.readFileSync(state, 'utf8'));
    if (!next) throw new Error('Unsupported Discord install-state/app.toml. Check the selected version.');
    folder = 'app-' + next[1];
  } else {
    // Older installations may have no version selector. Only use an unambiguous install.
    const candidates = fs.readdirSync(root, { withFileTypes: true })
      .filter(d => d.isDirectory() && /^app-\d+(?:\.\d+){2,3}$/.test(d.name))
      .map(d => d.name).filter(name => fs.existsSync(path.join(root, name, 'Discord.exe')));
    if (candidates.length !== 1) throw new Error('Cannot identify a single installed Discord version.');
    folder = candidates[0];
  }
  const app = path.join(root, folder);
  if (!fs.existsSync(path.join(app, 'Discord.exe'))) throw new Error('Discord update is incomplete: ' + folder);
  return app;
}

function prepare(root, backupIni) {
  const app = selectedApp(root);
  if (!fs.existsSync(path.join(app, 'version.dll'))) {
    throw new Error('Drover base DLL is missing in ' + app + '. Install the base DLL using drover.exe, then retry.');
  }
  return applyExtension('install', app, '7890', backupIni);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && args[0] === '--repair-only')) throw new Error('Expected --repair-only or no arguments');
  const root = path.join(process.env.LOCALAPPDATA, 'Discord');
  const backupIni = path.join(__dirname, 'drover.example.ini');
  const changes = prepare(root, backupIni);
  if (changes) console.log('Voice relay repaired. An already-running Discord loads it after a full exit and relaunch.');
  if (args.length) return;
  const launcher = path.join(root, 'Discord.exe');
  if (!fs.existsSync(launcher)) throw new Error('Official Discord launcher is missing: ' + launcher);
  const child = spawn(launcher, [], { cwd: root, detached: true, stdio: 'ignore' });
  child.once('error', error => { console.error(error.message); process.exitCode = 1; });
  child.once('spawn', () => child.unref());
}

module.exports = { prepare };
if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
