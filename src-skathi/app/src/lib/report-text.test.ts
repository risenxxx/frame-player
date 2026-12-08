import { describe, expect, it } from 'vitest';

import { assemble, describeValue, feedbackBody, settingsLines, splitCompat, textBlocks } from './report-text';

describe('settings in a report', () => {
  it('prints choices and hides anything shaped like an address, a path or a credential', () => {
    const lines = settingsLines([
      [
        'torrent',
        JSON.stringify({
          seeding: false,
          encryption: 'prefer',
          route: 'auto',
          proxy: 'socks5://anna:hunter2@10.0.0.1:1080',
          dir: '/Volumes/Films',
          port: 6881,
        }),
      ],
      ['indexerApiKey', 'abc123'],
      ['relay', 'wss://relay.example.org'],
      ['locale', 'ru'],
      ['missing', null],
    ]);
    const text = lines.join('\n');
    expect(text).toContain('seeding=false');
    expect(text).toContain('encryption=prefer');
    expect(text).toContain('port=6881');
    for (const leak of ['hunter2', 'anna', '10.0.0.1', 'Films', 'abc123', 'relay.example']) {
      expect(text, leak).not.toContain(leak);
    }
    expect(text).toContain('locale: ru');
    expect(lines).toHaveLength(4);
  });

  it('does not print a free-form string even under an innocent key', () => {
    expect(describeValue('label', 'Anna’s room')).toBe('set');
    expect(describeValue('mode', 'fullscreen')).toBe('fullscreen');
  });

  it('summarises lists and nested records instead of printing them', () => {
    expect(describeValue('roots', ['/Users/anna/Private'])).toBe('[1]');
    expect(describeValue('picture', { a: { b: 1 } })).toBe('{a={1}}');
  });
});

describe('the assembled report', () => {
  it('has every section, and says where the mpv log went when it is not ours', () => {
    const text = assemble({
      generatedAt: new Date(Date.UTC(2026, 9, 23, 12, 0, 0)),
      summary: [['Version', '1.34.0']],
      playback: [['Source', 'nothing open']],
      casting: null,
      settings: [],
      frontend: { lines: ['12:00:00.000 [warn] x'], dropped: 0 },
      native: { lines: [], dropped: 3, capture: 'stderr captured' },
      mpv: null,
      mpvNote: '(mpv is not writing a log)',
      compat: [],
    });
    expect(text).toContain('Generated 2026-10-23 12:00:00 UTC');
    expect(text).toContain('## Interface log (1 lines)');
    expect(text).toContain('## Native log (0 lines, 3 older dropped; stderr captured)');
    expect(text).toContain('(mpv is not writing a log)');
    expect(text).not.toContain('## Casting');
  });

  it('names where the native log came from, and says so when there was nothing to read', () => {
    const base = {
      generatedAt: new Date(0),
      summary: [],
      playback: [],
      casting: null,
      settings: [],
      frontend: { lines: [], dropped: 0 },
      mpv: null,
      compat: [],
    };
    const fromFile = assemble({
      ...base,
      native: { lines: ['[cast] hello'], dropped: 0, capture: 'file frameplayer.log' },
      mpvNote: '(no log file found)',
    });
    expect(fromFile).toContain('## Native log (1 lines; file frameplayer.log)\n[cast] hello');
    expect(fromFile).toContain('## mpv log\n(no log file found)');

    const terminal = assemble({
      ...base,
      native: { lines: [], dropped: 0, capture: 'not collected: stderr is a terminal or a pipe in this run' },
      mpvNote: null,
    });
    expect(terminal).toContain('## Native log (0 lines; not collected: stderr is a terminal or a pipe in this run)');

    const none = assemble({ ...base, native: null, mpvNote: '(this version does not collect it)' });
    expect(none).toContain('## Native log\n(this version does not collect it)');
    expect(none).not.toContain('null');
  });

  it('puts the mpv log tail under a header that says how much of it is shown', () => {
    const text = assemble({
      generatedAt: new Date(0),
      summary: [],
      playback: [],
      casting: null,
      settings: [],
      frontend: { lines: [], dropped: 0 },
      native: null,
      mpv: { source: "the player's", tail: '[cplayer] v\n', total: 3 << 20, shown: 256 << 10 },
      mpvNote: null,
      compat: [],
    });
    expect(text).toContain("## mpv log (last 256 KiB of 3.0 MiB, the player's)\n[cplayer] v");
  });
});

describe("Skathi's compatibility warnings", () => {
  it('leave the interface log and are listed once each, at the end', () => {
    const { lines, compat } = splitCompat([
      '12:00:00.000 [warn] [skathi compat] css: text-wrap is not supported',
      '12:00:00.100 [info] opened',
      '12:00:01.000 [warn] [skathi compat] css: text-wrap is not supported',
      '12:00:02.000 [warn] [skathi compat] api: navigator.share',
      '12:00:03.000 [warn] someone quoted [skathi compat] here',
      '12:00:04.000 [warn] [skathi compat] css: text-wrap is not supported',
    ]);
    expect(lines).toEqual(['12:00:00.100 [info] opened', '12:00:03.000 [warn] someone quoted [skathi compat] here']);
    expect(compat).toEqual([
      { text: '[warn] [skathi compat] css: text-wrap is not supported', count: 3 },
      { text: '[warn] [skathi compat] api: navigator.share', count: 1 },
    ]);
    const text = assemble({
      generatedAt: new Date(0),
      summary: [],
      playback: [],
      casting: null,
      settings: [],
      frontend: { lines, dropped: 0 },
      native: null,
      mpv: null,
      mpvNote: null,
      compat,
    });
    expect(text.endsWith(
      '## Skathi compatibility warnings (2 distinct)\n' +
        '[warn] [skathi compat] css: text-wrap is not supported (×3)\n' +
        '[warn] [skathi compat] api: navigator.share',
    )).toBe(true);
  });

  it('add no section when there are none', () => {
    expect(splitCompat(['a']).compat).toEqual([]);
  });
});

describe('what Send posts', () => {
  const base = { message: '  it froze  ', email: '', report: 'REPORT', version: '2.0.0-beta.90', os: 'macOS 26.5.0' };

  it('carries the report with a problem and never with a request', () => {
    const problem = JSON.parse(feedbackBody({ ...base, kind: 'problem' }));
    expect(problem).toEqual({ kind: 'problem', message: 'it froze', email: null, report: 'REPORT', version: '2.0.0-beta.90', os: 'macOS 26.5.0' });
    const request = JSON.parse(feedbackBody({ ...base, kind: 'request' }));
    expect(request.report).toBeNull();
  });

  it('keeps the version and the system to the shapes the intake accepts', () => {
    const body = JSON.parse(feedbackBody({ ...base, kind: 'problem', version: '?', os: 'Windows 10.0.26100 «ARM»' }));
    expect(body.version).toBe('unknown');
    expect(body.os).toBe('Windows 10.0.26100 ARM');
    expect(body.version).toMatch(/^[0-9A-Za-z.+-]{1,64}$/);
    expect(body.os).toMatch(/^[0-9A-Za-z .,()_+-]{1,120}$/);
  });

  it('sends an email only when one was typed', () => {
    expect(JSON.parse(feedbackBody({ ...base, kind: 'problem', email: ' a@b.co ' })).email).toBe('a@b.co');
  });
});

describe('textBlocks', () => {
  it('splits by whole lines and joins back to the same text', () => {
    const text = Array.from({ length: 95 }, (_, i) => (i % 7 === 0 ? '' : `line ${i}`)).join('\n') + '\n';
    const blocks = textBlocks(text, 40);
    expect(blocks).toHaveLength(3);
    expect(blocks.join('\n')).toBe(text);
    expect(blocks[0].split('\n')).toHaveLength(40);
  });

  it('keeps a short or empty text whole', () => {
    expect(textBlocks('one\ntwo')).toEqual(['one\ntwo']);
    expect(textBlocks('')).toEqual(['']);
  });
});
