/// A slider on the bars is held from its press to its release (V2-17). The
/// release is listened for on the window by capture, so it is heard wherever
/// the pointer went, and the window's `blur` counts as one: a release outside
/// the window that never arrives must not pin the bars up. Returns the way to
/// let go by hand (the popup's own end of a drag), which is safe to call twice
/// and after the window's release has already ended the hold.
export function holdUntilRelease(target: EventTarget, onRelease: () => void): () => void {
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    target.removeEventListener('pointerup', release, true);
    target.removeEventListener('pointercancel', release, true);
    target.removeEventListener('blur', release);
    onRelease();
  };
  target.addEventListener('pointerup', release, true);
  target.addEventListener('pointercancel', release, true);
  target.addEventListener('blur', release);
  return release;
}
