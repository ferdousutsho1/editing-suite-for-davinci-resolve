'use strict';

// installer/EditingSuite.iss: the settings the plan fixes (never close Resolve, admin, ship no dev files
// and no .node), and the AppId shared with scripts/install.ps1's uninstall lookup.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const iss = fs.readFileSync(path.join(root, 'installer', 'EditingSuite.iss'), 'utf8').replace(/^﻿/, '');
const installPs1 = fs.readFileSync(path.join(root, 'scripts', 'install.ps1'), 'utf8');

// Lines of one [Section], comments dropped.
function section(name) {
  const out = [];
  let inside = false;
  for (const raw of iss.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[[^\]]+\]$/.test(line)) { inside = line.toLowerCase() === `[${name.toLowerCase()}]`; continue; }
    if (inside && line && !line.startsWith(';')) out.push(line);
  }
  return out;
}

function setup(key) {
  const line = section('Setup').find((l) => l.toLowerCase().startsWith(`${key.toLowerCase()}=`));
  return line && line.slice(key.length + 1).trim();
}

test('setup never closes Resolve and runs as admin', () => {
  assert.equal(setup('CloseApplications'), 'no');
  assert.equal(setup('PrivilegesRequired'), 'admin');
  assert.equal(setup('DisableDirPage'), 'yes');
  assert.match(setup('DefaultDirName'), /^\{commonappdata\}\\Blackmagic Design\\DaVinci Resolve\\Support\\Workflow Integration Plugins\\com\.editingsuite\.resolve$/);
  assert.equal(setup('OutputBaseFilename'), 'EditingSuite-Setup-{#AppVersion}');
});

test('files exclude the dev folder, the preview page and the .node', () => {
  const files = section('Files');
  assert.equal(files.length, 1);
  const excludes = /Excludes:\s*"([^"]*)"/.exec(files[0])[1].split(',').map((p) => p.replace(/^\\/, '').toLowerCase());
  for (const p of ['ui\\dev', 'ui\\preview.html', 'workflowintegration.node']) assert.ok(excludes.includes(p), p);
});

test('the ffmpeg entry is skipped in silent (update) installs and does not block', () => {
  const run = section('Run').find((l) => /Gyan\.FFmpeg/.test(l));
  assert.ok(run);
  assert.match(run, /Flags:[^;]*\bnowait\b/);
  assert.match(run, /Flags:[^;]*\bskipifsilent\b/);
  assert.match(run, /Check:\s*FfmpegMissing/);
});

test('install.ps1 looks up the same AppId as the installer', () => {
  const guid = /^\{\{([0-9A-F-]{36})\}$/i.exec(setup('AppId'))[1];
  assert.ok(installPs1.includes(`{${guid}}_is1`));
});

// The [Code] guards against writing or deleting through a link or outside the plugin folder.
const code = iss.replace(/\r\n/g, '\n').split(/^\[Code\]$/m)[1];

function body(name) {
  const start = code.search(new RegExp(`^(function|procedure) ${name}\\b`, 'm'));
  assert.ok(start >= 0, name);
  const end = code.slice(start).search(/^end;$/m);
  return code.slice(start, start + end);
}

test('code never uses DelTree', () => {
  assert.doesNotMatch(code, /\bDelTree\b/);
});

test('PrepareToInstall checks the target and re-checks the link after removing it', () => {
  const b = body('PrepareToInstall');
  assert.match(b, /Result := CheckTarget;/);
  assert.equal((b.match(/IsReparsePoint\(PluginDir\)/g) || []).length, 2);
});

test('CheckTarget refuses any {app} but the plugin folder and walks the parents for links', () => {
  const b = body('CheckTarget');
  assert.match(b, /CompareText\(RemoveBackslashUnlessRoot\(ExpandConstant\('\{app\}'\)\), PluginDir\) <> 0/);
  assert.match(b, /IsReparsePoint\(Dir\)/);
});

test('the clear and the uninstall act on the fixed plugin folder, guarded', () => {
  assert.match(body('CurStepChanged'), /if IsRealDir\(PluginDir\) then\s+DeleteContents\(PluginDir, NodeName\)/);
  const u = body('InitializeUninstall');
  assert.match(u, /CheckTarget/);
  assert.equal((u.match(/IsReparsePoint\(PluginDir\)/g) || []).length, 2);
});
