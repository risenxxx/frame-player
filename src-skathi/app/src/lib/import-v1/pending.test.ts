import { beforeEach, describe, expect, it } from 'vitest';
import { markOf } from './forgotten';
import { GROUPS, type Group } from './merge';
import { IMPORTED_KEY, applyPending, forgetInPending, lastImport, stashPending } from './pending';

beforeEach(() => localStorage.clear());

const here = (key: string) => localStorage.getItem(key);

describe('an import kept for the next start', () => {
  const theirs = {
    'frameplayer.volume': '70',
    'frameplayer.keys': '{"pause":["KeyP"]}',
    'frameplayer.somethingNew': '/Films/secret.mkv',
  };

  it('holds only the keys that may come over, and is merged into the stores as they are then', () => {
    stashPending('installed', theirs, new Set<Group>(GROUPS), here);
    expect(localStorage.getItem('frameplayer.importPending')).not.toContain('secret');
    // Chosen here between the import and the restart: it stands.
    localStorage.setItem('frameplayer.volume', '40');
    const record = applyPending(1234);
    expect(localStorage.getItem('frameplayer.volume')).toBe('40');
    expect(localStorage.getItem('frameplayer.keys')).toBe('{"pause":["KeyP"]}');
    expect(localStorage.getItem('frameplayer.importPending')).toBeNull();
    expect(record).toEqual({ at: 1234, kind: 'installed', groups: [...GROUPS], taken: { history: 0, tracks: 0, keys: 1, settings: 0 }, left: ['frameplayer.somethingNew'] });
    expect(lastImport()).toEqual(record);
  });

  it('holds nothing about a video under a folder excluded here or there, or anything watched while the history is off', () => {
    localStorage.setItem('frameplayer.history', '{"excluded":["/Private"]}');
    const watched = {
      'frameplayer.history': '{"excluded":["/Elsewhere"]}',
      'frameplayer.positions': '{"/Private/a.mkv":{"pos":1,"dur":2,"ts":3},"/Elsewhere/b.mkv":{"pos":1,"dur":2,"ts":3},"/Films/c.mkv":{"pos":1,"dur":2,"ts":3}}',
      'frameplayer.titles': '{"/Private/a.mkv":"A","/Films/c.mkv":"C"}',
      'frameplayer.subs': '["/Private/a.srt","/Films/c.srt"]',
    };
    stashPending('installed', watched, new Set<Group>(GROUPS), here);
    const kept = localStorage.getItem('frameplayer.importPending') ?? '';
    expect(kept).toContain('/Films/c.mkv');
    expect(kept).toContain('/Films/c.srt');
    expect(kept).not.toContain('a.mkv');
    expect(kept).not.toContain('a.srt');
    expect(kept).not.toContain('b.mkv');

    localStorage.setItem('frameplayer.history', '{"enabled":false}');
    stashPending('installed', watched, new Set<Group>(GROUPS), here);
    expect(localStorage.getItem('frameplayer.importPending')).not.toContain('.mkv');
  });

  it('loses what the viewer forgets while it waits, and keeps the rest', () => {
    const watched = {
      'frameplayer.volume': '70',
      'frameplayer.positions': '{"/Films/a.mkv":{"pos":1,"dur":2,"ts":3},"/Films/c.mkv":{"pos":1,"dur":2,"ts":3}}',
      'frameplayer.titles': '{"/Films/a.mkv":"A","/Films/c.mkv":"C"}',
    };
    stashPending('installed', watched, new Set<Group>(GROUPS), here);
    forgetInPending((id) => id === '/Films/a.mkv');
    const one = localStorage.getItem('frameplayer.importPending') ?? '';
    expect(one).not.toContain('a.mkv');
    expect(one).toContain('c.mkv');
    forgetInPending();
    const all = localStorage.getItem('frameplayer.importPending') ?? '';
    expect(all).not.toContain('.mkv');
    expect(all).toContain('frameplayer.volume');
  });

  it('loses it past an entry that cannot be read', () => {
    localStorage.setItem(
      'frameplayer.importPending',
      JSON.stringify({ kind: 'installed', groups: [...GROUPS], left: [], entries: { 'frameplayer.links': '{not json', 'frameplayer.positions': '{"/Private/a.mkv":{"pos":1,"dur":2,"ts":3}}', 'frameplayer.volume': '70' } }),
    );
    forgetInPending((id) => id.startsWith('/Private/'));
    const kept = localStorage.getItem('frameplayer.importPending') ?? '';
    expect(kept).not.toContain('a.mkv');
    expect(kept).not.toContain('not json');
    expect(kept).toContain('frameplayer.volume');
  });

  it('holds nothing forgotten here since version 1 wrote it', () => {
    localStorage.setItem('frameplayer.forgotten', JSON.stringify({ cleared: 0, ids: { [markOf('/Films/a.mkv')]: 600 }, before: 0 }));
    const watched = { 'frameplayer.positions': '{"/Films/a.mkv":{"pos":1,"dur":2,"ts":500},"/Films/c.mkv":{"pos":1,"dur":2,"ts":500}}' };
    stashPending('installed', watched, new Set<Group>(GROUPS), here);
    const kept = localStorage.getItem('frameplayer.importPending') ?? '';
    expect(kept).not.toContain('a.mkv');
    expect(kept).toContain('c.mkv');
  });

  it('is applied once', () => {
    stashPending('portable', theirs, new Set<Group>(['keys']), here);
    expect(applyPending()?.groups).toEqual(['keys']);
    expect(applyPending()).toBeNull();
    expect(localStorage.getItem('frameplayer.volume')).toBeNull();
  });

  it('that cannot be read is dropped, and the start goes on', () => {
    localStorage.setItem('frameplayer.importPending', '{not json');
    expect(applyPending()).toBeNull();
    expect(localStorage.getItem('frameplayer.importPending')).toBeNull();
    expect(localStorage.getItem(IMPORTED_KEY)).toBeNull();
  });
});
