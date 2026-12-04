<script lang="ts">
  /// Frame Player 2's mark: the same viewfinder as this player's logo, its
  /// corners in the amber of version 2's icon. Drawn wherever an announcement
  /// needs a picture of its own; never a colour the feed chose.
  interface Props {
    size?: number;
  }
  let { size = 13 }: Props = $props();
</script>

<svg class="mark" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
  <path fill="none" stroke="#f0843a" stroke-width="2.4" stroke-linecap="round" d="M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7"/>
  <path fill="#fff2dc" stroke="#fff2dc" stroke-width="1.6" stroke-linejoin="round" d="M10 9v6l5.4-3z"/>
</svg>

<style>
  .mark {
    flex: none;
  }
</style>
