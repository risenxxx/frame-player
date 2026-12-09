// mpv is created on the first open (`mpv-gate.ts`): what the page's calls do before it exists, and
// what reaches mpv once it does. The gate alone, then `mpv.ts` over the JS stand-in for `native:mpv`.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MpvGate } from './mpv-gate';

describe('MpvGate', () => {
  it('replays one write per name, in the order the names were first written', () => {
    const gate = new MpvGate();
    const sent: string[] = [];
    gate.hold('volume', () => sent.push('volume=40'));
    gate.hold('hwdec', () => sent.push('hwdec=no'));
    gate.hold('volume', () => sent.push('volume=55'));
    expect(gate.pending).toBe(2);
    expect(sent).toEqual([]);
    gate.opened();
    expect(sent).toEqual(['volume=55', 'hwdec=no']);
    expect(gate.pending).toBe(0);
    expect(gate.up).toBe(true);
  });

  it('is up before the replay, so a write made by a replayed one goes straight through', () => {
    const gate = new MpvGate();
    const seen: boolean[] = [];
    gate.hold('a', () => seen.push(gate.up));
    gate.opened();
    expect(seen).toEqual([true]);
  });

  it('creates through the creator, once it is registered, and only while down', async () => {
    const gate = new MpvGate();
    await gate.create(); // nobody registered: nothing to do, and no failure
    const create = vi.fn(async () => gate.opened());
    gate.creator(create);
    await gate.create();
    await gate.create();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('settles an open whose creation failed, and holds again after a close', async () => {
    const gate = new MpvGate();
    gate.creator(() => Promise.reject(new Error('no libmpv')));
    await expect(gate.create()).resolves.toBeUndefined();
    gate.opened();
    gate.closed();
    expect(gate.up).toBe(false);
    const sent: string[] = [];
    gate.hold('pause', () => sent.push('pause'));
    expect(sent).toEqual([]);
  });
});

describe('the host layer before and after mpv exists', () => {
  // A fresh `mpv.ts` (and its gate) for each test, over the stand-in that `native.ts` takes in node.
  let host: typeof import('./mpv');
  let native: typeof import('./native').mpv;

  beforeEach(async () => {
    vi.resetModules();
    host = await import('./mpv');
    native = (await import('./native')).mpv;
  });

  it('sends nothing to mpv before it exists, and refuses a read', async () => {
    const command = vi.spyOn(native, 'command');
    const setProperty = vi.spyOn(native, 'setProperty');
    const getProperty = vi.spyOn(native, 'getProperty');
    await host.setProperty('volume', 40);
    await host.command('set', ['hwdec', 'no']);
    await host.command('cycle', ['pause']);
    await host.command('stop');
    await expect(host.getProperty('volume', 'double')).rejects.toBe('mpv is not initialized');
    expect(command).not.toHaveBeenCalled();
    expect(setProperty).not.toHaveBeenCalled();
    expect(getProperty).not.toHaveBeenCalled();
  });

  it('writes what was held right after init, before anything sent after it, and drops the toggle', async () => {
    const order: string[] = [];
    vi.spyOn(native, 'init').mockImplementation(() => void order.push('init'));
    vi.spyOn(native, 'command').mockImplementation((name, args) => void order.push(`${name} ${args.join(' ')}`));
    vi.spyOn(native, 'setProperty').mockImplementation((name, value) => void order.push(`${name}=${value}`));
    await host.setProperty('start', '+30');
    await host.command('cycle', ['mute']);
    await host.command('set', ['sub-fonts-dir', '/fonts']);
    await host.setProperty('start', '+45');
    await host.init({});
    await host.command('loadfile', ['/films/a.mkv']);
    expect(order).toEqual(['init', 'start=+45', 'set sub-fonts-dir /fonts', 'loadfile /films/a.mkv']);
  });

  it('creates mpv for an open that arrives first, and opens into it', async () => {
    const order: string[] = [];
    vi.spyOn(native, 'init').mockImplementation(() => void order.push('init'));
    vi.spyOn(native, 'command').mockImplementation((name) => void order.push(name));
    const create = vi.fn(() => host.init({}));
    host.createOnOpen(create);
    await host.setProperty('pause', false);
    vi.spyOn(native, 'setProperty').mockImplementation((name, value) => void order.push(`${name}=${value}`));
    await host.command('loadfile', ['/films/a.mkv']);
    expect(create).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['init', 'pause=false', 'loadfile']);
    // Up from here: a read crosses, and a second open creates nothing.
    await host.command('loadfile', ['/films/b.mkv']);
    expect(create).toHaveBeenCalledTimes(1);
    await expect(host.getProperty('volume', 'double')).resolves.toBe(0);
  });

  it('lets an open fail the usual way when mpv could not be created', async () => {
    vi.spyOn(native, 'command').mockImplementation(() => {
      throw new Error('mpv is not initialized');
    });
    host.createOnOpen(() => Promise.reject(new Error('mpv_initialize: error')));
    await expect(host.command('loadfile', ['/films/a.mkv'])).rejects.toBe('mpv is not initialized');
  });
});
