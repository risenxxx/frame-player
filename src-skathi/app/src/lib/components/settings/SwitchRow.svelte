<script lang="ts">
  /// A settings row whose control is a switch.
  import type { Snippet } from 'svelte';
  import { t, type MessageKey } from '$lib/i18n.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';

  interface Props {
    id: MessageKey;
    hint?: string;
    on: boolean;
    disabled?: boolean;
    muted?: boolean;
    more?: Snippet;
    onclick: () => void;
  }

  let { id, hint, on, disabled = false, muted = false, more, onclick }: Props = $props();
</script>

<SettingRow {id} {hint} {muted} {more}>
  <button class="switch" class:on role="switch" aria-checked={on} aria-label={t(id)} {disabled} {onclick}>
    <span class="switch-knob"></span>
  </button>
</SettingRow>
