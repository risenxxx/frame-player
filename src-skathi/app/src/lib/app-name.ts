/// The player's own name, as its window, its title bar and its start screen say it. Text a viewer
/// reads in a sentence is in the dictionaries and carries the name there.
export const APP_NAME = 'Frame Player 2';

/// Whether a version is a beta of the release it names (`2.0.0-beta.3`). "Beta" is said by a tag taken
/// from the version, so that it goes by itself with 2.0.0; it is in no name and no identifier.
export function isBeta(version: string): boolean {
  return /^\d+\.\d+\.\d+-beta\b/.test(version);
}
