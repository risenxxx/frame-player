/**
 * The device check reads the description the row was found at. It used to work
 * the URL out of the control URL, which a Samsung's (`/upnp/control/AVTransport1`)
 * does not allow: the check read the origin, got an error page, and reported a
 * renderer called "?".
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked: { ip: string; castPort: number | null; dlnaLocation: string | null }[] = [];
let answer: { id: string; state: 'ok' | 'warn' | 'fail' | 'info' | 'timeout'; detail: string }[] = [];

vi.mock('$host/cast', async (orig) => ({
  ...(await orig<typeof import('$host/cast')>()),
  castDiagnose: vi.fn(async (arg: (typeof asked)[number]) => {
    asked.push(arg);
    return answer;
  }),
}));

import { diagnoseDevice } from './cast/diagnosis';
import type { TvDevice } from './cast/state.svelte';

const samsung: TvDevice = {
  key: 'k',
  name: 'TV',
  model: 'Tizen',
  ip: '192.0.2.48',
  dlna: {
    id: 'uuid-1',
    name: 'TV',
    model: 'Tizen',
    ip: '192.0.2.48',
    location: 'http://192.0.2.48:9197/dmr/description.xml',
    control_url: 'http://192.0.2.48:9197/upnp/control/AVTransport1',
    rendering_url: 'http://192.0.2.48:9197/upnp/control/RenderingControl1',
    mimes: ['video/mp4'],
  },
};

beforeEach(() => {
  asked.length = 0;
  answer = [{ id: 'subnet', state: 'ok', detail: '192.0.2.10' }];
});

describe('diagnoseDevice', () => {
  it('reads the LOCATION discovery found, not a guess from the control URL', async () => {
    await diagnoseDevice(samsung);
    expect(asked).toEqual([{ ip: '192.0.2.48', castPort: null, dlnaLocation: 'http://192.0.2.48:9197/dmr/description.xml' }]);
  });

  it('asks nothing of DLNA for a Cast-only row', async () => {
    await diagnoseDevice({ ...samsung, dlna: undefined, cast: { id: 'c', name: 'TV', model: '', ip: '192.0.2.48', port: 8009 } });
    expect(asked[0]).toEqual({ ip: '192.0.2.48', castPort: 8009, dlnaLocation: null });
  });

  it('says a DLNA row without a LOCATION cannot be read, rather than that there is no DLNA', async () => {
    answer = [{ id: 'dlna_absent', state: 'info', detail: '' }];
    const lines = await diagnoseDevice({ ...samsung, dlna: { ...samsung.dlna!, location: '' } });
    expect(asked[0].dlnaLocation).toBeNull();
    expect(lines).toEqual([{ id: 'dlna_description', state: 'fail', detail: 'no SSDP LOCATION' }]);
  });

  it('turns a failed call into one failed line', async () => {
    const { castDiagnose } = await import('$host/cast');
    vi.mocked(castDiagnose).mockRejectedValueOnce('gone');
    expect(await diagnoseDevice(samsung)).toEqual([{ id: 'diagnosis', state: 'fail', detail: 'gone' }]);
  });
});

describe('mimeAdvertised', () => {
  it('knows the AVI and DivX aliases a renderer may list', async () => {
    const { mimeAdvertised } = await import('./cast/devices');
    expect(mimeAdvertised(['video/x-avi'], 'avi')).toBe('video/x-avi');
    expect(mimeAdvertised(['VIDEO/X-DIVX'], 'avi')).toBe('video/x-divx');
    expect(mimeAdvertised(['video/x-divx'], 'divx')).toBe('video/x-divx');
    expect(mimeAdvertised(['video/avi'], 'divx')).toBe('video/avi');
    expect(mimeAdvertised(['video/mp4'], 'divx')).toBeNull();
  });
});
