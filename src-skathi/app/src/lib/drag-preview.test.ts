import { describe, expect, it } from 'vitest';

import { loadDragPreview, previewShown } from './drag-preview';

describe('loadDragPreview', () => {
  it('is on until it is switched off', () => {
    expect(loadDragPreview(null)).toBe(true);
    expect(loadDragPreview('1')).toBe(true);
    expect(loadDragPreview('junk')).toBe(true);
    expect(loadDragPreview('0')).toBe(false);
  });
});

describe('previewShown', () => {
  it('shows nothing that has nothing to show', () => {
    expect(previewShown(false, false, true)).toBe(false);
    expect(previewShown(false, true, false)).toBe(false);
  });

  it('keeps the preview through a drag while the setting is on', () => {
    expect(previewShown(true, true, true)).toBe(true);
  });

  it('takes it away from a press until the next hover move while the setting is off', () => {
    expect(previewShown(true, true, false)).toBe(false);
    expect(previewShown(true, false, false)).toBe(true);
  });
});
