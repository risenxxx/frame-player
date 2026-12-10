/**
 * The subtitle panel's automatic search: what it may send, and for which file.
 *
 * The search opens by itself for a local file, and what it sends names what is being
 * watched — so it must answer for the file the dialog was opened for, never one under
 * an excluded folder, and never the last file's title under the next file's name.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  player: {
    filePath: null as string | null,
    filename: null as string | null,
    mediaTitle: null as string | null,
    mediaTitleOf: null as string | null,
    ownTitle: null as string | null,
    hasFile: false,
    displayTitle: '',
    subTracks: [],
  },
  slang: null as null | (() => void),
}));

vi.mock('$host/mpv', () => ({
  // `slang` waits until the test lets it go: the window in which the file can change.
  getProperty: vi.fn((name: string) =>
    name === 'slang' ? new Promise<null>((resolve) => (fake.slang = () => resolve(null))) : Promise.resolve(null),
  ),
}));
vi.mock('$host/subtitle-search', () => ({
  SUB_CHANGED: 'changed',
  subsAccount: vi.fn(async () => null),
  subsDeleteFile: vi.fn(),
  subsDownload: vi.fn(),
  subsLogin: vi.fn(),
  subsLogout: vi.fn(),
  subsSearch: vi.fn(async () => ({ items: [], match_kind: 'none', hash_tried: false, hash_blocked: false })),
}));
vi.mock('$lib/player.svelte', () => ({
  player: fake.player,
  attachSecondSub: vi.fn(),
  attachTrack: vi.fn(),
  removeSubTrack: vi.fn(),
}));
vi.mock('$lib/history.svelte', () => ({
  downloadedSubIdentity: vi.fn(() => null),
  forgetDownloadedSub: vi.fn(),
  isPrivatePath: (path: string) => path.startsWith('/Private/'),
  rememberDownloadedSub: vi.fn(),
}));
vi.mock('$lib/osd.svelte', () => ({ showOsd: vi.fn() }));
vi.mock('$lib/tracks.svelte', () => ({ rememberSecondTrack: vi.fn(), setSubSpeedHere: vi.fn() }));

import { subsAccount, subsLogout, subsSearch } from '$host/subtitle-search';
import { loadSubsAccount, openSubsDialog, subs, subsSignOut } from './subs.svelte';

const searched = subsSearch as unknown as ReturnType<typeof vi.fn>;

function playing(path: string) {
  fake.player.filePath = path;
  fake.player.filename = path.split('/').pop()!;
  fake.player.hasFile = true;
}

/// Open the dialog, let `during` run while it waits on mpv, then let it finish.
async function open(during: () => void = () => {}) {
  const opening = openSubsDialog();
  during();
  fake.slang?.();
  await opening;
}

beforeEach(() => {
  searched.mockClear();
  fake.slang = null;
  subs.busy = false;
});

describe('the automatic search', () => {
  it('runs for a local file, with that file and its own title', async () => {
    playing('/Films/Some.Film.mkv');
    await open();
    expect(searched).toHaveBeenCalledTimes(1);
    expect(searched.mock.calls[0][0]).toMatchObject({ path: '/Films/Some.Film.mkv', query: 'Some Film' });
  });

  it('does not run for a file under an excluded folder', async () => {
    playing('/Private/Secret.Title.mkv');
    await open();
    expect(searched).not.toHaveBeenCalled();
  });

  it('does not send a private title when the file turns public during the wait', async () => {
    playing('/Private/Secret.Title.mkv');
    await open(() => playing('/Films/Some.Film.mkv'));
    // The query was this dialog's file's; the search would have gone out under the next one.
    expect(searched).not.toHaveBeenCalled();
  });

  it('takes the title mpv reported only for the file it was reported for', async () => {
    playing('/Films/Some.Film.mkv');
    // Still the last file's: arrived before this path.
    fake.player.mediaTitle = 'Secret Title';
    fake.player.ownTitle = 'Secret Title';
    fake.player.mediaTitleOf = '/Private/Secret.Title.mkv';
    await open();
    expect(searched.mock.calls[0][0]).toMatchObject({ query: 'Some Film' });
    fake.player.mediaTitleOf = null;
    fake.player.ownTitle = null;
  });
});

describe('the account line', () => {
  const account = subsAccount as unknown as ReturnType<typeof vi.fn>;
  const logout = subsLogout as unknown as ReturnType<typeof vi.fn>;
  const me = { signed_in: true, username: 'me' };

  it('is not read while a sign-out is under way', async () => {
    playing('/Private/Secret.Title.mkv');
    account.mockClear();
    subs.authBusy = true;
    await open();
    expect(account).not.toHaveBeenCalled();
    subs.authBusy = false;
  });

  it('drops a read that began before a sign-out', async () => {
    let answer!: (value: unknown) => void;
    account.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    logout.mockImplementationOnce(async () => ({ signed_in: false, username: null }));
    subs.account = me as unknown as typeof subs.account;
    const reading = loadSubsAccount(true);
    await subsSignOut();
    answer(me);
    await reading;
    expect(subs.account?.signed_in).toBe(false);
  });
});
