/**
 * Rebuild shared/announce/vectors/ — the feeds both players' tests read —
 * signed with the committed TEST key (which only a debug build trusts).
 *
 *   bun scripts/announce/vectors.ts
 *
 * The expectations live beside them in expect.json, written here too, so a
 * vector and what it must mean cannot drift apart.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateKeyFrom, signFeed } from './sign-lib';

const root = join(import.meta.dirname, '../../shared/announce');
const out = join(root, 'vectors');
const key = privateKeyFrom(readFileSync(join(root, 'test-key.pem'), 'utf8'));

const L = (en: string, ru: string, zh: string) => ({ en, ru, zh });
const SHA = 'a'.repeat(64);

const invitation = {
  id: 'frame-player-2',
  priority: 10,
  for: {
    player: ['v1'],
    platform: ['macos', 'windows'],
    minVersion: '1.52.0',
    from: '2026-12-10T09:00:00Z',
    until: '2027-03-01T00:00:00Z',
    rollout: 100,
    notIfInstalled: 'frameplayer2',
  },
  show: {
    titlebar: { emphasis: 'accent' },
    start: { emphasis: 'accent' },
    auto: { as: 'notification', when: 'launch', delay: 4, autoClose: 15, times: 1 },
  },
  label: L('Frame Player 2', 'Frame Player 2', 'Frame Player 2'),
  tag: L('Beta', 'Бета', '测试版'),
  short: L('Frame Player 2 is ready to try', 'Frame Player 2 можно попробовать', 'Frame Player 2 现可试用'),
  post: {
    layout: 'media-top',
    title: L('Frame Player 2', 'Frame Player 2', 'Frame Player 2'),
    blocks: [
      { type: 'image', src: 'media/frame-player-2.aaaaaa.webp', sha256: SHA, alt: L('Frame Player 2', 'Frame Player 2', 'Frame Player 2') },
      {
        type: 'text',
        md: L(
          'A new interface with **no web page inside**: it opens faster and takes less memory. [Read more](https://frameplayer.app/blog/frame-player-2).',
          'Новый интерфейс **без веб-страницы внутри**: открывается быстрее и занимает меньше памяти. [Подробнее](https://frameplayer.app/ru/blog/frame-player-2).',
          '全新界面，**内部不再有网页**：启动更快，占用内存更少。[了解详情](https://frameplayer.app/zh/blog/frame-player-2)。',
        ),
      },
      {
        type: 'list',
        items: {
          en: ['Installs beside this version and changes nothing in it', 'History, settings and hotkeys are copied on first start'],
          ru: ['Ставится рядом с этой версией и ничего в ней не меняет', 'История, настройки и горячие клавиши копируются при первом запуске'],
          zh: ['与当前版本并存安装，不会改动当前版本', '首次启动时会复制观看记录、设置和快捷键'],
        },
      },
    ],
    actions: [
      {
        kind: 'open',
        label: L('Download Frame Player 2', 'Скачать Frame Player 2', '下载 Frame Player 2'),
        url: {
          en: 'https://frameplayer.app/blog/frame-player-2',
          ru: 'https://frameplayer.app/ru/blog/frame-player-2',
          zh: 'https://frameplayer.app/zh/blog/frame-player-2',
        },
      },
      { kind: 'dismiss' },
    ],
  },
};

const video = {
  id: 'whats-next',
  priority: 5,
  for: { player: ['v1', 'v2'] },
  show: { start: { emphasis: 'quiet' } },
  label: L('New video', 'Новое видео', '新视频'),
  short: L('What is next for Frame Player', 'Что дальше с Frame Player', 'Frame Player 的下一步'),
  post: {
    layout: 'media-top',
    title: L('What is next for Frame Player', 'Что дальше с Frame Player', 'Frame Player 的下一步'),
    blocks: [
      {
        type: 'video',
        poster: 'media/whats-next.bbbbbb.webp',
        posterSha256: SHA,
        sources: [
          { type: 'youtube', id: 'aqz-KE-bpKQ' },
          { type: 'file', src: 'media/whats-next.cccccc.mp4', subtitles: { en: 'media/whats-next.en.vtt', ru: 'media/whats-next.ru.vtt' } },
        ],
      },
      { type: 'text', md: L('Four minutes on the winter plans.', 'Четыре минуты о планах на зиму.', '4 分钟了解冬季计划。') },
    ],
    actions: [{ kind: 'open', label: L('Discuss on GitHub', 'Обсудить на GitHub', '在 GitHub 上讨论'), url: 'https://github.com/risenxxx/frame-player/discussions' }],
  },
};

const onlyV2 = { ...video, id: 'v2-only', for: { player: ['v2'] } };
const expired = { ...video, id: 'expired', for: { player: ['v1'], until: '2020-01-01T00:00:00Z' } };
const later = { ...video, id: 'later', for: { player: ['v1'], from: '2100-01-01T00:00:00Z' } };
const unrolled = { ...video, id: 'not-yet-rolled', for: { player: ['v1'], rollout: 10 } };

function write(name: string, feed: unknown, tamper = false) {
  const body = Buffer.from(JSON.stringify(feed, null, 2) + '\n');
  const sig = signFeed(body, key);
  if (tamper) {
    // One byte of the text, after signing: "ready" becomes "Ready".
    const i = body.indexOf('ready to try');
    body[i] = 'R'.charCodeAt(0);
  }
  writeFileSync(join(out, `${name}.json`), body);
  writeFileSync(join(out, `${name}.json.sig`), sig + '\n');
}

const valid = { format: 1, serial: 42, published: '2026-12-10T09:00:00Z', entries: [video, onlyV2, expired, invitation, later, unrolled] };
write('valid', valid);
write('tampered', valid, true);
write('lower-serial', { ...valid, serial: 41 });
write('unknown-format', { ...valid, format: 2, serial: 43 });
write('unknown-block', {
  format: 1,
  serial: 44,
  entries: [
    {
      ...invitation,
      id: 'with-poll',
      post: {
        ...invitation.post,
        blocks: [
          invitation.post.blocks[1],
          { type: 'poll', question: L('Which?', 'Какой?', '哪个？'), options: ['a', 'b'] },
          invitation.post.blocks[2],
        ],
      },
    },
  ],
});

writeFileSync(
  join(out, 'expect.json'),
  JSON.stringify(
    {
      $comment: 'What a player must conclude from each vector, for the target below. Written by scripts/announce/vectors.ts.',
      target: { player: 'v1', platform: 'macos', version: '1.52.0', now: '2026-12-15T00:00:00Z', draw: 42 },
      valid: { verified: true, serial: 42, selected: ['frame-player-2', 'whats-next'] },
      tampered: { verified: false },
      'lower-serial': { verified: true, serial: 41, refusedAfter: 'valid' },
      'unknown-format': { verified: true, drawn: false },
      'unknown-block': { verified: true, serial: 44, blockTypes: ['text', 'list'] },
    },
    null,
    2,
  ) + '\n',
);
console.log('vectors written to', out);
