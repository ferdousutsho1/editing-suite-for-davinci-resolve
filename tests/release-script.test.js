'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'release.ps1'), 'utf8').replace(/\r\n/g, '\n');
const at = (needle) => {
  const i = src.indexOf(needle);
  assert.ok(i >= 0, `release.ps1 should contain: ${needle}`);
  return i;
};

test('release.ps1 runs every refusal check before it touches any file', () => {
  const firstWrite = at('WriteAllText($f.Path');
  for (const check of ['status --porcelain', 'rev-parse --abbrev-ref HEAD', 'git tag --list', 'remote get-url origin', "-notmatch '^"]) {
    assert.ok(at(check) < firstWrite, `${check} must come before the first version-file write`);
  }
});

test('release.ps1 restores the version files unless the release was committed', () => {
  assert.ok(at('finally') > at('npm test'));
  assert.match(src, /if \(-not \$committed\)[\s\S]*WriteAllBytes\(\$f\.Path, \$f\.Original\)/);
});

test('release.ps1 commits, tags and pushes only after the dry-run exit, and never before tests', () => {
  assert.ok(at('npm test') < at('build-installer.ps1'));
  assert.ok(at('if ($DryRun) {\n        Write-Host') < at('Invoke-Git commit'));
  assert.ok(at('Invoke-Git commit') < at('Invoke-Git tag -a $tag'));
  assert.ok(at('Invoke-Git tag -a $tag') < at('Invoke-Git push origin main $tag'));
  assert.ok(at('Invoke-Git push') < at('& gh release create'));
  assert.ok(at('Read-Host') < at('Invoke-Git commit'), 'confirmation precedes the commit');
  assert.ok(src.includes('--verify-tag') && src.includes('gh release view'));
  assert.ok(at('git fetch origin') < at('WriteAllText($f.Path') && at('ls-remote --tags') < at('WriteAllText($f.Path'));
  assert.ok(src.includes('Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'));
});
