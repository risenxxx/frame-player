<script lang="ts">
  /// "The torrent is about to go through a VPN — go past it?"
  ///
  /// Asked at the first torrent of a run, and only when the system route is
  /// really a tunnel (see `askAboutVpn`) — a VPN that is installed but not
  /// routing asks nothing. It leads with the fact, then the cost of the
  /// alternative, because the alternative has one that is easy to miss: past the
  /// VPN, the swarm sees this machine's own address.
  ///
  /// **Neither answer is the default button.** Enter does nothing here on
  /// purpose: one of the two choices is about where traffic goes and what it
  /// exposes, and a keystroke meant for something else must not make it.
  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';

  interface Props {
    /// What the system route goes through now — "utun4", "WireGuard".
    via: string;
    /// The way out past it — "Wi-Fi".
    direct: string;
    onAnswer: (choice: 'bypass' | 'vpn', remember: boolean) => void;
  }

  let { via, direct, onAnswer }: Props = $props();

  let remember = $state(false);
</script>

<Dialog title={t('torrent.vpn_ask_title')} variant="link" onclose={() => onAnswer('vpn', false)}>
  <div class="vpn-body">{t('torrent.vpn_ask_body', { via, direct })}</div>
  <div class="note wait"><Glyph name="warn" />{t('torrent.vpn_ask_exposed')}</div>
  <div class="vpn-remember">
    <button
      class="switch"
      class:on={remember}
      role="switch"
      aria-checked={remember}
      aria-label={t('torrent.vpn_ask_remember')}
      onclick={() => (remember = !remember)}
    ><span class="switch-knob"></span></button>
    <span>{t('torrent.vpn_ask_remember')}</span>
  </div>
  {#snippet footer()}
    <button class="btn-fill" onclick={() => onAnswer('vpn', remember)}>
      {t('torrent.vpn_ask_keep')}
    </button>
    <span class="dlg-space"></span>
    <button class="btn-outline" onclick={() => onAnswer('bypass', remember)}>
      {t('torrent.vpn_ask_bypass')}
    </button>
  {/snippet}
</Dialog>

<style>
  .vpn-body {
    margin-bottom: 12px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
  }

  .vpn-remember {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
    color: var(--fg);
    font-size: 13.5px;
  }
</style>
