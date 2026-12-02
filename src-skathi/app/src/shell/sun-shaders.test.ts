import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/// The two backdrop shaders repeat each other's parameters, noise and colours
/// (a shader file cannot include another). A change to one that is not made
/// to the other is two different suns under one switch.
/// A checkout on Windows may hold them with CRLF ends; the tests read lines.
const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../../shaders/${name}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const source = read('onboarding-sun.glsl');
const detail = read('onboarding-sun-detail.glsl');

const between = (text: string, from: string, to: string, nth = 0) => {
  let at = -1;
  for (let k = 0; k <= nth; k++) at = text.indexOf(from, at + 1);
  return text.slice(at, text.indexOf(to, at));
};

describe('the backdrop shaders', () => {
  it('declare the same parameters with the same defaults', () => {
    const params = (text: string) => text.slice(text.indexOf('//!PARAM'), text.indexOf('//!HOOK'));
    expect(params(detail)).toBe(params(source));
  });

  it('use the same noise in both passes', () => {
    const noise = between(source, 'vec3 mod289(vec3 x)', '// Ember');
    expect(between(detail, 'vec3 mod289(vec3 x)', '\nvec4 hook()', 0).trim()).toBe(noise.trim());
    expect(between(detail, 'vec3 mod289(vec3 x)', '// Ember', 1)).toBe(noise);
  });

  it('colour the surface alike', () => {
    expect(between(detail, '// Ember', 'vec4 hook()')).toBe(between(source, '// Ember', 'vec4 hook()'));
  });

  it('draw everything outside the disc alike', () => {
    const tail = (text: string) => text.slice(text.lastIndexOf('  // The corona and prominences wait'));
    expect(tail(detail)).toBe(tail(source));
  });

  it('hook the source in every pass, the second pass at the output\'s size', () => {
    // Never OUTPUT: that hook is after mpv's colour management, and what it writes is taken for
    // the target's own encoding (an HDR target showed the sun flat red).
    expect(source.match(/^\/\/!HOOK .*$/gm)).toEqual(['//!HOOK MAIN']);
    expect(detail.match(/^\/\/!HOOK .*$/gm)).toEqual(['//!HOOK MAIN', '//!HOOK MAIN']);
    expect(detail).toContain('//!SAVE SUNBASE');
    const second = detail.slice(detail.lastIndexOf('//!HOOK MAIN'), detail.lastIndexOf('//!DESC'));
    expect(second.split('\n').filter(Boolean)).toEqual(['//!HOOK MAIN', '//!BIND HOOKED', '//!BIND SUNBASE', '//!WIDTH OUTPUT.w', '//!HEIGHT OUTPUT.h']);
    expect(source).not.toMatch(/^\/\/!(WIDTH|HEIGHT) /m);
  });
});
