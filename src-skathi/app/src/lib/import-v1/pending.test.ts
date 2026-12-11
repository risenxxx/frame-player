import { beforeEach, describe, expect, it } from 'vitest';
import { GROUPS, type Group } from './merge';
import { IMPORTED_KEY, applyPending, lastImport, stashPending } from './pending';

beforeEach(() => localStorage.clear());

describe('an import kept for the next start', () => {
  const theirs = {
    'frameplayer.volume': '70',
    'frameplayer.keys': '{"pause":["KeyP"]}',
    'frameplayer.somethingNew': '/Films/secret.mkv',
  };

  it('holds only the keys that may come over, and is merged into the stores as they are then', () => {
    stashPending('installed', theirs, new Set<Group>(GROUPS));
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

  it('is applied once', () => {
    stashPending('portable', theirs, new Set<Group>(['keys']));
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
