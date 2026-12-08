import { describe, expect, it } from 'vitest';

import { admit, castTitle, stillCurrent, titleFromRead } from './admission';

describe('castTitle', () => {
  it('sends nothing for a private file, whatever its title', () => {
    expect(castTitle(true, '/Private/a.mkv', 'A Film')).toBeNull();
    expect(castTitle(true, '/Private/a.mkv', null)).toBeNull();
  });

  it("sends the file's own title, else its name", () => {
    expect(castTitle(false, '/Films/a.mkv', 'A Film')).toBe('A Film');
    expect(castTitle(false, '/Films/The.Film.2024.mkv', null)).toBe('The Film 2024');
    expect(castTitle(false, '/Films/The.Film.2024.mkv', '  ')).toBe('The Film 2024');
  });
});

describe('titleFromRead', () => {
  const a = admit(1, '/Films/one.mkv', false);

  it('takes a title read while mpv held the file throughout', () => {
    expect(titleFromRead(a, '/Films/one.mkv', 'Episode One', '/Films/one.mkv')).toBe('Episode One');
  });

  it('falls back to the file name when the read may be the next file', () => {
    expect(titleFromRead(a, '/Films/one.mkv', 'Episode Two', '/Films/two.mkv')).toBe('one');
    expect(titleFromRead(a, '/Films/two.mkv', 'Episode Two', '/Films/one.mkv')).toBe('one');
    expect(titleFromRead(a, null, null, null)).toBe('one');
  });

  it('gives a private load nothing even when the read is good', () => {
    const p = admit(2, '/Private/one.mkv', true);
    expect(titleFromRead(p, '/Private/one.mkv', 'Secret', '/Private/one.mkv')).toBeNull();
  });
});

describe('stillCurrent', () => {
  const a = admit(3, '/Films/one.mkv', false);

  it('holds while the load is the newest and mpv is on its file', () => {
    expect(stillCurrent(a, 3, '/Films/one.mkv')).toBe(true);
  });

  it('goes stale when a newer load begins', () => {
    expect(stillCurrent(a, 4, '/Films/one.mkv')).toBe(false);
  });

  it('goes stale when mpv moves to another file', () => {
    expect(stillCurrent(a, 3, '/Films/two.mkv')).toBe(false);
    expect(stillCurrent(a, 3, null)).toBe(false);
  });
});
