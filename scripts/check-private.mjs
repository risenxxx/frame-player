#!/usr/bin/env node
// The repository is public, and every pushed commit stays readable by its hash for good, so a
// private detail has to be stopped before the commit, not found after it. This check looks for:
//   - this machine's home folder, the user's name as a path segment (/Users/<name>/, C:\Users\<name>\)
//     and the machine's host name: found at run time, never written down here;
//   - the patterns in `<git dir>/info/private-patterns`, one JavaScript regular expression a line
//     (case-insensitive, `#` starts a comment): other machines, private repositories, people,
//     addresses on a home network. The file is not tracked, so the list itself stays private; it
//     lives in the repository's common git dir, so every worktree reads the same one.
// Usage:
//   node scripts/check-private.mjs            every tracked file (a gate)
//   node scripts/check-private.mjs --staged   the lines a commit adds (.githooks/pre-commit)
// Under CI (`CI` set) the machine's own details are a runner's, not anybody's, and are skipped.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const staged = process.argv.includes('--staged');
const run = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30 });
// Every path below is the repository's, whichever folder the check is started from (the app's
// gates run it from src-skathi/app, where a plain `git ls-files` would list only that subtree).
const root = run(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
const git = (...args) => run(root, args);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @type {{ re: RegExp, why: string }[]} */
const patterns = [];
if (!process.env.CI) {
  // The home folder as it is, wherever it is (`/srv/accounts/<name>` included), either separator.
  const home = os.homedir().replace(/[\\/]+$/, '');
  if (home.split(/[\\/]/).filter(Boolean).length >= 2) {
    const re = home.split(/[\\/]/).map(escape).join('[\\\\/]');
    patterns.push({ re: new RegExp(`${re}(?:[\\\\/]|$|\\b)`, 'i'), why: "this machine's home folder" });
  }
  const user = os.userInfo().username;
  if (user && user.length >= 3) {
    patterns.push({
      re: new RegExp(`[\\\\/](?:Users|home)[\\\\/]${escape(user)}(?:[\\\\/]|$|\\b)`, 'i'),
      why: "the user's name as a path segment",
    });
  }
  const host = os.hostname().split('.')[0];
  if (host && host.length >= 4 && host.toLowerCase() !== 'localhost') {
    patterns.push({ re: new RegExp(`\\b${escape(host)}\\b`, 'i'), why: "this machine's host name" });
  }
}
const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
const local = path.join(common, 'info', 'private-patterns');
if (existsSync(local)) {
  for (const raw of readFileSync(local, 'utf8').split('\n')) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    try {
      patterns.push({ re: new RegExp(line, 'i'), why: 'a pattern of info/private-patterns' });
    } catch (e) {
      console.error(`check-private: a pattern in ${local} does not compile: ${line} (${e.message})`);
      process.exit(2);
    }
  }
}
if (patterns.length === 0) process.exit(0);

/** @type {string[]} */
const hits = [];
const look = (file, n, text) => {
  for (const p of patterns) {
    if (p.re.test(text)) hits.push(`${file}:${n}: ${p.why}`);
  }
};

if (staged) {
  // A file's name is published too, and it is read on its own, NUL-separated and unquoted: a patch
  // has no `+++ ` header for an empty file, a rename alone or a binary one, and quotes a name
  // outside ASCII in octal escapes (`caf\303\251`), which a pattern written as text never matches.
  for (const name of git('diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z').split('\0')) {
    if (name) look(name, 0, name);
  }
  let file = '';
  let n = 0;
  // A file's header runs from `diff --git` to its first `@@`; only there is `+++ ` the new name,
  // kept only to say where a line is. Inside a hunk an added line `++ x` reads `+++ x` too, and it
  // is content to check.
  let header = false;
  const patch = git('-c', 'core.quotePath=false', 'diff', '--cached', '-U0', '--no-color', '--no-ext-diff');
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) header = true;
    else if (header && line.startsWith('+++ ')) file = line.slice(4).replace(/^"?b\//, '').replace(/"$/, '');
    else if (line.startsWith('@@')) {
      header = false;
      n = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    } else if (!header && line.startsWith('+')) look(file, n++, line.slice(1));
  }
} else {
  for (const file of git('ls-files', '-z').split('\0')) {
    const abs = path.join(root, file);
    if (!file || !existsSync(abs)) continue;
    look(file, 0, file); // a file's name is published too
    let text;
    try {
      const buf = readFileSync(abs);
      if (buf.length > 8 << 20 || buf.subarray(0, 8000).includes(0)) continue;
      text = buf.toString('utf8');
    } catch {
      continue;
    }
    text.split('\n').forEach((line, i) => look(file, i + 1, line));
  }
}

if (hits.length) {
  console.error('check-private: the repository is public, and these would be published:');
  for (const h of hits) console.error(`  ${h}`);
  console.error('Replace them (a placeholder, a model name, an example address) before committing.');
  process.exit(1);
}
