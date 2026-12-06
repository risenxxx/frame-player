// node --test scripts/check-private.test.mjs — the checker against a throwaway repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-private.mjs');

/** A fresh repository with one private pattern; `files` are committed, `stage` only added. */
function repo(files = {}, stage = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'check-private-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, '.git', 'info', 'private-patterns'), 'PRIVATE_SENTINEL\n');
  const put = (map) => {
    for (const [name, text] of Object.entries(map)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
      git('add', name);
    }
  };
  put(files);
  if (Object.keys(files).length) git('commit', '-q', '-m', 'init');
  put(stage);
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

function check(cwd, args = [], env = { CI: '1' }) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CI: '', ...env },
  });
  return { code: r.status, err: r.stderr };
}

test('an added line that starts with ++ is content, not a file header', () => {
  const r = repo({ 'a.txt': 'clean\n' }, { 'a.txt': 'clean\n++ PRIVATE_SENTINEL\n' });
  try {
    const { code, err } = check(r.dir, ['--staged']);
    assert.equal(code, 1);
    assert.match(err, /a\.txt:2: a pattern of info\/private-patterns/);
  } finally {
    r.done();
  }
});

test('the staged check names the file and the line', () => {
  const r = repo({}, { 'dir/b.txt': 'one\nPRIVATE_SENTINEL\n' });
  try {
    const { code, err } = check(r.dir, ['--staged']);
    assert.equal(code, 1);
    assert.match(err, /dir\/b\.txt:2:/);
  } finally {
    r.done();
  }
});

test('the full scan covers the whole repository from a subfolder', () => {
  const r = repo({ 'top.txt': 'PRIVATE_SENTINEL\n', 'sub/app/x.txt': 'clean\n' });
  try {
    const { code, err } = check(path.join(r.dir, 'sub', 'app'));
    assert.equal(code, 1);
    assert.match(err, /top\.txt:1:/);
  } finally {
    r.done();
  }
});

test('a clean repository passes in both modes', () => {
  const r = repo({ 'a.txt': 'clean\n' }, { 'b.txt': 'also clean\n' });
  try {
    assert.equal(check(r.dir).code, 0);
    assert.equal(check(r.dir, ['--staged']).code, 0);
  } finally {
    r.done();
  }
});

test('a home folder outside /Users and /home is found', () => {
  const home = '/srv/accounts/zed-example';
  const r = repo({ 'a.txt': `see ${home}/notes.txt\n` });
  try {
    const { code, err } = check(r.dir, [], { CI: '', HOME: home, USERPROFILE: home });
    assert.equal(code, 1);
    assert.match(err, /a\.txt:1: this machine's home folder/);
  } finally {
    r.done();
  }
});

test("a file's name is checked too", () => {
  const r = repo({}, { 'PRIVATE_SENTINEL.md': 'clean\n' });
  try {
    assert.equal(check(r.dir, ['--staged']).code, 1);
    assert.equal(check(r.dir).code, 1);
  } finally {
    r.done();
  }
});

test('a staged name with no patch header of its own is checked: empty, binary, renamed', () => {
  for (const [files, stage, after] of [
    [{}, { 'PRIVATE_SENTINEL.md': '' }, null],
    [{}, { 'PRIVATE_SENTINEL.bin': Buffer.from([0, 1, 2, 0]) }, null],
    [{ 'plain.txt': 'clean\n' }, {}, ['mv', 'plain.txt', 'PRIVATE_SENTINEL.txt']],
  ]) {
    const r = repo(files, stage);
    try {
      if (after) execFileSync('git', after, { cwd: r.dir, stdio: 'pipe' });
      const { code, err } = check(r.dir, ['--staged']);
      assert.equal(code, 1, JSON.stringify({ stage: Object.keys(stage), after }));
      assert.match(err, /PRIVATE_SENTINEL\.\w+:0: a pattern of info\/private-patterns/);
    } finally {
      r.done();
    }
  }
});

test('a name outside ASCII is checked as it is written, not as git quotes it', () => {
  const r = repo({}, { 'café-note.txt': 'clean\n' });
  try {
    writeFileSync(path.join(r.dir, '.git', 'info', 'private-patterns'), 'café\n');
    const { code, err } = check(r.dir, ['--staged']);
    assert.equal(code, 1);
    assert.match(err, /café-note\.txt:0:/);
  } finally {
    r.done();
  }
});

test('content outside ASCII is reported under the name as it is written', () => {
  const r = repo({}, { 'café-note.txt': 'clean\nPRIVATE_SENTINEL\n' });
  try {
    const { code, err } = check(r.dir, ['--staged']);
    assert.equal(code, 1);
    assert.match(err, /café-note\.txt:2:/);
  } finally {
    r.done();
  }
});
