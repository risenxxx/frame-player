// SvelteKit's shell, by hand: `+layout.ts`'s side effects and `load()`, then `+layout` around
// `+page` (Root.svelte). The interface is this project's own `lib/` and `routes/`.
// No top-level await: Skathi's production bundle refused it until 0.10 (SK0004), where a payload became
// ES modules. The start is left as it was written for that.
//
// The runtime's entry is imported before the shell: it installs the document (`toggleAttribute` and
// the rest of the DOM surface) that the shell's first lines write to. The host layer's import of
// `@skathi-native/runtime` used to do that on the way; `skathi:app`, where it takes the window from
// now, is the objects alone.
import { mount } from '@skathi-native/runtime/svelte';
// An import from version 1 that waits for this start, merged into the stores before any module reads one.
import './shell/import-first';
import './shell/start';
import { load } from './routes/+layout';
import Root from './shell/Root.svelte';
import { loadDeclaredFonts } from './shell/fonts';
import { installBarPin } from './dev/bar-pin';
import { loadChosenFaces } from './lib/face.svelte';

installBarPin();
void load().then(() => {
  mount(Root);
  loadDeclaredFonts();
  loadChosenFaces();
});
