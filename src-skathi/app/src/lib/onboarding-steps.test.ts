import { describe, expect, it } from 'vitest';

import { findVersion1 } from '$host/import-v1';
import { DICTS } from './i18n.svelte';
import { ALL_STEPS, habitsPauseKey, moveStep, panelKey, stepsFor } from './onboarding-steps';

describe("onboarding's steps", () => {
  it('leave the import out while the host cannot', () => {
    expect(stepsFor({ canImport: false, looks: true })).toEqual(['look', 'habits', 'done']);
  });

  it('have the import after the habits, once the host can', () => {
    expect(stepsFor({ canImport: true, looks: true })).toEqual(['look', 'habits', 'import', 'done']);
  });

  it('have no look where there is one look', () => {
    expect(stepsFor({ canImport: true, looks: false })).toEqual(['habits', 'import', 'done']);
    expect(stepsFor({ canImport: false, looks: false })).toEqual(['habits', 'done']);
  });

  it('each have a title', () => {
    for (const step of ALL_STEPS) expect(DICTS.ru, step).toHaveProperty([`onb.${step}_title`]);
  });

  it('are walked inside the list', () => {
    const steps = stepsFor({ canImport: true, looks: true });
    expect(moveStep(steps, 0, 1)).toBe(1);
    expect(moveStep(steps, 0, -1)).toBe(0);
    expect(moveStep(steps, 3, 1)).toBe(3);
    expect(moveStep(stepsFor({ canImport: false, looks: true }), 2, 1)).toBe(2);
  });
});

describe("the panel's keys", () => {
  it('Enter is the primary button, or the control the keyboard is on', () => {
    expect(panelKey('Enter', false)).toBe('primary');
    expect(panelKey('NumpadEnter', false)).toBe('primary');
    expect(panelKey('Enter', true)).toBeNull();
  });

  it('Escape leaves, wherever the focus is', () => {
    expect(panelKey('Escape', false)).toBe('skip');
    expect(panelKey('Escape', true)).toBe('skip');
  });

  it('nothing else is the panel’s', () => {
    expect(panelKey('Space', false)).toBeNull();
    expect(panelKey('KeyO', false)).toBeNull();
  });
});

describe('the import from version 1', () => {
  it('is not offered by a host that cannot do it', async () => {
    expect(await findVersion1()).toEqual([]);
  });
});

describe('habitsPauseKey', () => {
  it('pauses the sun unless Space belongs to a control the keyboard is on', () => {
    expect(habitsPauseKey('Space', false)).toBe(true);
    expect(habitsPauseKey('KeyK', false)).toBe(true);
    expect(habitsPauseKey('Space', true)).toBe(false);
    expect(habitsPauseKey('KeyK', true)).toBe(true);
  });
});
