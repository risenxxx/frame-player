/**
 * `bun run test` (Node's own runner — the site has no other test dependency).
 * The choice and the rewrite are what every installed player's update goes
 * through, so they are held here rather than to a deploy.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  GITHUB_FIRST_COUNTRIES,
  downloadTarget,
  firstSource,
  manifestFiles,
  releaseFileName,
  rewriteManifest,
  type Manifest,
} from './update-source.ts'

const RELEASE = 'https://github.com/frameplayer/frame-player/releases/download/v1.53.1'
const BUCKET = 'https://updates.example'

test('a listed country gets GitHub, any other the bucket', () => {
  assert.deepEqual(GITHUB_FIRST_COUNTRIES, ['RU'])
  assert.equal(firstSource('RU'), 'github')
  assert.equal(firstSource('ru'), 'github')
  assert.equal(firstSource('DE'), 'bucket')
  assert.equal(firstSource('US'), 'bucket')
})

test('an unknown country gets GitHub', () => {
  for (const country of [undefined, null, '', 'XX', 'T1', 'R', 'RUS', '1A']) {
    assert.equal(firstSource(country), 'github', String(country))
  }
})

test('the mirror gets GitHub whatever the country', () => {
  assert.equal(firstSource('DE', true), 'github')
})

test('a release URL names its file; anything else names none', () => {
  assert.equal(releaseFileName(`${RELEASE}/FramePlayer_1.53.1_x64-setup.exe`), 'FramePlayer_1.53.1_x64-setup.exe')
  assert.equal(releaseFileName(`${BUCKET}/FramePlayer_1.53.1_x64-setup.exe`), null)
  assert.equal(releaseFileName(`${RELEASE}/sub/FramePlayer.exe`), null)
  assert.equal(releaseFileName(`${RELEASE}/..`), null)
  assert.equal(
    releaseFileName('https://github.com/risenxxx/frame-player/releases/download/v1.53.1/FramePlayer_1.53.1_x64.zip'),
    'FramePlayer_1.53.1_x64.zip',
  )
  assert.equal(releaseFileName('https://github.com/someone-else/frame-player/releases/download/v1/a.exe'), null)
})

const manifest: Manifest = {
  version: '1.53.1',
  notes: 'notes',
  pub_date: '2026-12-08T00:00:00Z',
  platforms: {
    'windows-x86_64': { signature: 'sig-exe', url: `${RELEASE}/FramePlayer_1.53.1_x64-setup.exe` },
    'windows-x86_64-zip': { signature: 'sig-zip', url: `${RELEASE}/FramePlayer_1.53.1_x64.zip` },
    'darwin-aarch64': { signature: 'sig-mac', url: `${RELEASE}/FramePlayer_1.53.1_aarch64.app.tar.gz` },
    'linux-x86_64': { signature: 'sig-other', url: 'https://elsewhere.example/file' },
  },
}

test('the manifest points at the bucket for the files it holds, signatures untouched', () => {
  const held = new Set(['FramePlayer_1.53.1_x64-setup.exe', 'FramePlayer_1.53.1_aarch64.app.tar.gz'])
  const out = rewriteManifest(manifest, `${BUCKET}/`, held)
  assert.equal(out.version, '1.53.1')
  assert.equal(out.notes, 'notes')
  assert.equal(out.pub_date, manifest.pub_date)
  assert.deepEqual(out.platforms!['windows-x86_64'], { signature: 'sig-exe', url: `${BUCKET}/FramePlayer_1.53.1_x64-setup.exe` })
  assert.deepEqual(out.platforms!['darwin-aarch64'], { signature: 'sig-mac', url: `${BUCKET}/FramePlayer_1.53.1_aarch64.app.tar.gz` })
  // Not in the bucket: stays on the release.
  assert.deepEqual(out.platforms!['windows-x86_64-zip'], manifest.platforms!['windows-x86_64-zip'])
  // Not a release file: left alone.
  assert.deepEqual(out.platforms!['linux-x86_64'], manifest.platforms!['linux-x86_64'])
  // The input is not modified.
  assert.equal(manifest.platforms!['windows-x86_64']!.url, `${RELEASE}/FramePlayer_1.53.1_x64-setup.exe`)
})

test('a manifest without platforms passes through', () => {
  const bare: Manifest = { version: '1.0.0' }
  assert.equal(rewriteManifest(bare, BUCKET, new Set()), bare)
})

test('the files to look for are the release files, each once', () => {
  const twice: Manifest = {
    platforms: {
      a: { url: `${RELEASE}/x.zip` },
      b: { url: `${RELEASE}/x.zip` },
      c: { url: 'https://elsewhere.example/y' },
      d: {},
    },
  }
  assert.deepEqual(manifestFiles(twice), ['x.zip'])
})

test('a download goes to the bucket only when the bucket has it', () => {
  const targets = {
    github: { '/download/windows': `${RELEASE}/a.exe`, '/download/macos': `${RELEASE}/b.dmg` },
    bucket: { '/download/windows': `${BUCKET}/a.exe` },
  }
  assert.equal(downloadTarget(targets, '/download/windows', 'bucket'), `${BUCKET}/a.exe`)
  assert.equal(downloadTarget(targets, '/download/windows', 'github'), `${RELEASE}/a.exe`)
  assert.equal(downloadTarget(targets, '/download/macos', 'bucket'), `${RELEASE}/b.dmg`)
  assert.equal(downloadTarget(targets, '/download/linux', 'bucket'), null)
})
