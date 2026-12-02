<script lang="ts">
  /// A text field of a settings row, which is saved when the viewer has
  /// finished with it: on Enter and on leaving it, and only if it was changed.
  /// Not on every keystroke, since half an address is an address too; and by
  /// hand, since a text field has no `change` event here.
  interface Props {
    value: string;
    placeholder?: string;
    label: string;
    onsave: (value: string) => void;
  }

  let { value, placeholder, label, onsave }: Props = $props();

  function commit(el: HTMLInputElement) {
    if (el.value === value) return;
    onsave(el.value);
    // What was saved may not be what was typed: trimmed, or the default.
    el.value = value;
  }
</script>

<input
  class="link-input set-field"
  type="text"
  {value}
  {placeholder}
  spellcheck="false"
  autocapitalize="off"
  autocorrect="off"
  autocomplete="off"
  aria-label={label}
  onblur={(e) => commit(e.currentTarget)}
  onkeydown={(e) => {
    // No `stopPropagation`: a key typed here already belongs to the field
    // (`onKeydown` in input.svelte.ts), and Escape must still close the sheet.
    if (e.key === 'Enter') commit(e.currentTarget);
  }}
/>
