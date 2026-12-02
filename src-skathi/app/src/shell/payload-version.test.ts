import { describe, expect, it } from 'vitest';
import config from '../../sk.config.json';
import { configWithVersion, payloadVersion, versionProblem } from '../../../scripts/payload-version.mjs';

/// The build's one version (`FP_VERSION`, scripts/payload-version.mjs): what it accepts, what it
/// writes for sk, and how it reads the number back out of a payload before a package is made.
describe('the version a build writes into the payload', () => {
  it('takes a release and a beta', () => {
    for (const v of ['2.0.0', '2.0.0-beta.32', '2.1.10-rc.1', '0.0.1-alpha', '65535.0.0', '2.0.0-beta-2.x']) {
      expect(versionProblem(v), v).toBeNull();
    }
  });

  it('refuses what a package or the comparison would read differently', () => {
    const bad = ['', 'v2.0.0', '2.0', '2.0.0.1', '2.0.0 ', ' 2.0.0', '2.0.0-', '2.0.0-beta..1', '2.0.0-beta.01',
      '2.0.0+5', '2.0.0-beta.1+5', '02.0.0', '65536.0.0', '2.0.0-бета', 'beta.32'];
    for (const v of bad) expect(versionProblem(v), JSON.stringify(v)).toBeTypeOf('string');
    expect(versionProblem(undefined)).toBeTypeOf('string');
  });

  it("accepts the config's own version, which a build without the variable carries", () => {
    expect(versionProblem(config.version)).toBeNull();
  });

  it('changes the version of the config and nothing else', () => {
    const text = JSON.stringify(config);
    const built = JSON.parse(configWithVersion(text, '2.0.0-beta.99'));
    expect(built).toEqual({ ...config, version: '2.0.0-beta.99' });
    expect(Object.keys(built)).toEqual(Object.keys(config));
    expect(() => configWithVersion('{"name":"x"}', '2.0.0')).toThrow();
  });

  it("reads the app's version from a payload's manifest, not the runtime's or the host's", () => {
    const manifest =
      '{"format":1,"name":"frameplayer","productName":"Frame Player 2","version":"2.0.0-beta.99","skathi":"0.9.0",' +
      '"host":{"version":"0.9.0","variant":"no-devtools"},"runtime":{"version":"0.9.0","protocol":"9306eb98"}}';
    expect(payloadVersion(`sk/app.jsonsk/window.json\0\0${manifest}\0{"title":"Frame Player"}`)).toBe('2.0.0-beta.99');
    expect(payloadVersion(new TextEncoder().encode(manifest))).toBe('2.0.0-beta.99');
    expect(payloadVersion('{"runtime":{"version":"0.9.0","protocol":"9306eb98"}}')).toBeUndefined();
  });
});
