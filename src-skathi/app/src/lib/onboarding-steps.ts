/**
 * Onboarding's steps, pure: which of them a run has, and how a run is walked.
 *
 * The look and the accent in one panel (with the language as a small control of
 * its own), the habits people differ on (a click, the wheel, the home screen, the next file, the time
 * left and the history), the import of version 1's data where there is something to import, and what
 * to know before the first film. The import comes after the habits: it takes a setting only where this
 * player still has its default (`import-v1/merge.ts`), so a habit just picked is not overwritten, and
 * its restart comes back at the last step rather than in the middle of the set-up.
 *
 * The list is decided once, as onboarding opens. A step whose subject the
 * host does not have is not in it at all: a run never stops at a step with
 * nothing to do.
 */

export const ALL_STEPS = ['look', 'habits', 'import', 'done'] as const;
export type OnboardingStep = (typeof ALL_STEPS)[number];

export interface StepCaps {
  /// The host found version 1's data and can copy it (`$host/import-v1`).
  canImport: boolean;
  /// The host draws more than one look.
  looks: boolean;
}

export function stepsFor(caps: StepCaps): OnboardingStep[] {
  return ALL_STEPS.filter((step) => {
    if (step === 'import') return caps.canImport;
    if (step === 'look') return caps.looks;
    return true;
  });
}

/** Where a move by `by` lands: inside the list, whatever was asked. */
export function moveStep(steps: readonly OnboardingStep[], index: number, by: number): number {
  return Math.max(0, Math.min(steps.length - 1, index + by));
}

/// What a key asks of the panel. Null is nobody's: the focused control's own,
/// or not a key of the panel.
export type PanelKey = 'primary' | 'skip' | null;

/**
 * Enter is the panel's primary button, unless it is the focused control's:
 * one reached with the keyboard (`onControl`) is pressed by it as anywhere. A
 * control a mouse click left the focus on is not, or Enter would pick the
 * same card again. Escape leaves.
 */
export function panelKey(code: string, onControl: boolean): PanelKey {
  if (code === 'Enter' || code === 'NumpadEnter') return onControl ? null : 'primary';
  return code === 'Escape' ? 'skip' : null;
}

/**
 * On the Habits step the play/pause key is tried on the sun, as a click is. Space on a panel
 * control the keyboard is on (`onControl`) is that control's own, as Enter is (`panelKey`); the
 * pause's other keys are not a control's and stay the pause's.
 */
export function habitsPauseKey(code: string, onControl: boolean): boolean {
  return !(onControl && code === 'Space');
}
