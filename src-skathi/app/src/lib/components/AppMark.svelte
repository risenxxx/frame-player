<script lang="ts">
  /// The app's mark as the icon draws it (`icons/icon-macos.svg`): amber corners on a gradient and a
  /// pale cream triangle. Never the accent: the mark is the app's, wherever it stands (the title bar,
  /// About, the news badge). The size is the caller's (`class`).
  let { class: cls = '' }: { class?: string } = $props();
  const uid = $props.id();
  const id = `mark-${uid}`;
</script>

<svg class="app-mark {cls}" viewBox="0 0 24 24" aria-hidden="true">
  <defs>
    <linearGradient {id} gradientUnits="userSpaceOnUse" x1="3" y1="2" x2="20" y2="22">
      <stop offset="0" stop-color="#ffc46b" />
      <stop offset="0.5" stop-color="#f0843a" />
      <stop offset="1" stop-color="#d9501f" />
    </linearGradient>
  </defs>
  <path
    fill="none"
    stroke="url(#{id})"
    stroke-width="2.4"
    stroke-linecap="round"
    d="M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7"
  />
  <path fill="#fff2dc" stroke="#fff2dc" stroke-width="1.6" stroke-linejoin="round" d="M10 9v6l5.4-3z" />
</svg>
