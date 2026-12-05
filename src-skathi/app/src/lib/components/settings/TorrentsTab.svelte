<script lang="ts">
  /// Settings → Torrents: the catalog, the swarm's network, and where the data
  /// is kept.
  import { torrentDir as torrentDirHost } from '$host/torrents';

  import { t } from '$lib/i18n.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import SetField from '$lib/components/settings/SetField.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import {
    net,
    refreshNet,
    refreshPortStatus,
    sameRoute,
    setVpnAsk,
    torrent,
    torrentPrefs,
    type Encryption,
    type Route,
  } from '$lib/torrent.svelte';
  import { pickTorrentDir, resetTorrentDir } from '$lib/open.svelte';
  import { proxyLooksValid } from '$lib/source';
  import {
    DEFAULT_TMDB,
    INDEXER_EXAMPLE,
    catalog,
    indexerApiKey,
    indexerUrl,
    setCatalogEnabled,
    setIndexerApiKey,
    setIndexerUrl,
    setTmdbUrl,
    tmdbUrl,
  } from '$lib/catalog.svelte';

  interface Props {
    /// Page-owned because they act on the torrent session, not on a setting:
    /// one stops the session and rebuilds it, the other deletes data off the
    /// disk.
    onToggleSeeding: () => void;
    onTogglePortForward: () => void;
    onSetProxy: (url: string) => void;
    onSetEncryption: (mode: Encryption) => void;
    onSetRoute: (route: Route) => void;
    onClearTorrentCache: () => void;
    /// The proxy field's text. The dialog's rather than this tab's: an address
    /// that cannot work is kept in the field and not applied (see `saveProxy`),
    /// and it has to still be there after a visit to another tab.
    proxyVal: string;
    /// Where torrents are written and whether that is the default, as last
    /// read — the dialog's, so a second visit shows the last answer while it
    /// asks again.
    torrentDir: string | null;
    torrentDirDefault: boolean;
  }

  let {
    onToggleSeeding,
    onTogglePortForward,
    onSetProxy,
    onSetEncryption,
    onSetRoute,
    onClearTorrentCache,
    proxyVal = $bindable(),
    torrentDir = $bindable(),
    torrentDirDefault = $bindable(),
  }: Props = $props();

  // ---- Torrents ----
  /// The three encryption modes, in the order they escalate. A table rather
  /// than three hand-written buttons: the labels and the values then cannot
  /// drift apart, which is the whole failure a pill row has.
  const ENCRYPTION_MODES: readonly {
    id: Encryption;
    label: 'torrent.enc_off' | 'torrent.enc_on' | 'torrent.enc_only';
  }[] = [
    { id: 'off', label: 'torrent.enc_off' },
    { id: 'on', label: 'torrent.enc_on' },
    { id: 'only', label: 'torrent.enc_only' },
  ];

  // The same shape as the relay in History: written on leaving rather than on every
  // keystroke, since applying it tears the session down and a half-typed host
  // would do that for a value nobody meant to save.
  const proxyOk = $derived(proxyLooksValid(proxyVal));

  function saveProxy(next: string) {
    const url = next.trim();
    proxyVal = url;
    // Judged from the local rather than from the derived beside it. A `$derived`
    // does re-evaluate the moment it is read again, so `proxyOk` here would be
    // the new value — but that is a rule to lean on knowingly, and this reads
    // the same either way. A shape that cannot work is kept in the field and
    // not applied: the session would refuse it, and losing a working proxy over
    // a typo in progress is worse than waiting for the address to be finished.
    if (proxyLooksValid(url)) onSetProxy(url);
  }

  // ---- The catalog ----
  // Same shape as the relay in History and for the same reason: a half-typed host is
  // a host, and the field has to show what will actually be used rather than
  // what was typed — an empty entry falls back to the default rather than
  // turning the feature off, which is what the switch beside it is for.
  let indexerVal = $state(indexerUrl());
  let indexerKeyVal = $state(indexerApiKey());
  let tmdbVal = $state(tmdbUrl());

  function saveIndexer(next: string) {
    setIndexerUrl(next);
    indexerVal = indexerUrl();
  }

  function saveIndexerKey(next: string) {
    setIndexerApiKey(next);
    indexerKeyVal = indexerApiKey();
  }

  function saveTmdb(next: string) {
    setTmdbUrl(next);
    tmdbVal = tmdbUrl();
  }


  /// Ask the router when the section that shows the answer comes up, and only
  /// then: it is an SSDP search plus a SOAP round trip, and asking on every
  /// settings opening would spend it on six tabs out of seven. Re-reads on each
  /// visit rather than caching, because the answer legitimately changes — a
  /// mapping appears once the first torrent builds the session. This tab is
  /// mounted only while it is showing, so mounting is the visit.
  $effect(() => {
    void refreshPortStatus();
    void readTorrentDir();
    void refreshNet();
  });

  /// Where torrents are written, read from Rust rather than kept here: the
  /// preference lives beside the data (a dot-file in the state directory) so
  /// that a command arriving before this dialog has ever been opened still puts
  /// files in the right place.
  async function readTorrentDir() {
    const answer = await torrentDirHost<[string, boolean]>().catch(() => null);
    if (!answer) return;
    // Assigned one at a time rather than destructured: `check-runes` reads
    // writes syntactically, and a destructuring assignment is not one it sees —
    // which would report this state as never written and make the gate a
    // warning people learn to ignore.
    torrentDir = answer[0];
    torrentDirDefault = answer[1];
  }

  /// What the session is built with: a one-run answer to the VPN question
  /// wins over the setting, and the list has to show what is really in use.
  const routeNow = $derived<Route>(net.runRoute ?? torrentPrefs.route);

  /// A named interface that is not there right now — unplugged, a VPN that is
  /// off. Still listed, still selected: silently dropping it would change a
  /// choice about where traffic goes behind the viewer's back, and a torrent
  /// refused with "that interface is not connected" is the honest outcome.
  const missingIface = $derived.by(() => {
    const r = routeNow;
    if (r.kind !== 'iface' || !net.view) return null;
    return net.view.interfaces.some((i) => i.name === r.name) ? null : r.name;
  });

  /// Past the VPN: the swarm sees this machine's own address. A named tunnel
  /// is not that, and neither is an interface that is not there to use.
  const exposed = $derived.by(() => {
    const r = routeNow;
    if (r.kind === 'direct') return true;
    if (r.kind !== 'iface') return false;
    const iface = net.view?.interfaces.find((i) => i.name === r.name);
    return !!iface && !iface.vpn;
  });

  function ifaceLabel(name: string | null): string {
    if (!name) return '';
    return net.view?.interfaces.find((i) => i.name === name)?.label ?? name;
  }

  /// Where the system would send the swarm right now, read off the system
  /// rather than guessed from names — see `net_route::default_route_iface`.
  const routeLine = $derived.by(() => {
    const v = net.view;
    if (!v?.via) return null;
    return v.via_vpn
      ? t('torrent.route_via_vpn', { name: ifaceLabel(v.via) })
      : t('torrent.route_via_direct', { name: ifaceLabel(v.via) });
  });

  /// The sentence under the switch. `null` while it is off — a row that is off
  /// has nothing to report, and a line saying so would be noise on the setting
  /// most people will never turn on.
  const portLine = $derived.by(() => {
    if (!torrentPrefs.portForward) return null;
    if (torrent.portChecking) return t('torrent.port_checking');
    const s = torrent.portStatus;
    if (!s) return null;
    if (s.state === 'mapped') {
      return t('torrent.port_mapped', { port: s.port, detail: s.detail ?? '' });
    }
    if (s.state === 'unmapped') return t('torrent.port_unmapped', { port: s.port });
    if (s.state === 'no_router') return t('torrent.port_no_router');
    return t('torrent.port_no_session');
  });
</script>

<div class="set-group">{t('sec.catalog')}</div>
<div class="set-panel">
  <!-- First in the tab, because "how do I find a release" comes before
       "what happens to one I have". On by default, but the switch stays:
       this is the only surface in the player that tells a third party what
       somebody is *looking for* rather than acting on a file they already
       hold, which is an argument for a way out rather than for hiding the
       feature from everyone who never opens this sheet. -->
  <SwitchRow
    id="catalog.setting"
    hint={t('catalog.setting_hint')}
    on={catalog.enabled}
    onclick={() => setCatalogEnabled(!catalog.enabled)}
  />

  <!-- Shown only once the catalog is on: an address for a feature nobody
       has enabled is a question about something that is not happening. -->
  {#if catalog.enabled}
    <!-- The metadata service first, because it is the one the player itself
         depends on: without it the panel still works but has no pictures,
         which is the difference a viewer notices immediately. -->
    <SettingRow id="catalog.tmdb_label" hint={t('catalog.tmdb_hint')}>
      <SetField
        value={tmdbVal}
        placeholder={DEFAULT_TMDB}
        label={t('catalog.tmdb_label')}
        onsave={saveTmdb}
      />
    </SettingRow>

    <SettingRow id="catalog.indexer_label" hint={t('catalog.indexer_hint')}>
      <div class="indexer">
      <!-- The placeholder is whatever is *actually* being used when the
           viewer has set nothing — the service's suggestion, when there is
           one — and otherwise the shape of the address to paste, which is
           the one thing the hint cannot show as well as an example can. -->
      <SetField
        value={indexerVal}
        placeholder={catalog.suggested || INDEXER_EXAMPLE}
        label={t('catalog.indexer_label')}
        onsave={saveIndexer}
      />
      <!-- Its own field because that is where both servers show it: the
           feed link in one place, the key on the dashboard or in the
           settings. A key left inside the pasted address works as well. -->
      <SetField
        value={indexerKeyVal}
        placeholder={t('catalog.indexer_key')}
        label={t('catalog.indexer_key')}
        onsave={saveIndexerKey}
      />
      </div>
    </SettingRow>
  {/if}
</div>

<div class="set-group">{t('sec.network')}</div>
<div class="set-panel">

  <!-- Seeding was under the privacy controls, on the argument that it is
       the same kind of decision as an excluded folder — what leaves this
       machine. That argument still holds and is not why it moved: a
       viewer looking for anything about torrents had no section to look
       in, and found the switch and the cache button by reading a tab
       named "Основные" to the bottom. The two are here together because
       they are the whole of what this player decides about a torrent —
       what goes out, and what stays on the disk. A switch, because it is
       on/off; the hint carries the legal weight. -->
  <SwitchRow
    id="torrent.seed"
    hint={t('torrent.seed_hint')}
    on={torrentPrefs.seeding}
    onclick={onToggleSeeding}
  />

  <!-- **A pill and not a switch, because the middle value is the answer.**
       Off / when possible / encrypted only: the middle one prefers MSE and
       redials in the clear for a peer that will not do it, which is why it is
       the default and why nobody should have to find this setting. The strict
       one is for a network where the plaintext handshake is precisely what
       gets cut — measured against the live Sintel swarm, a magnet still
       resolved from the swarm in 840 ms and the file streamed at 2.2 MB/s
       from 24 peers with every unencrypted peer refused, so it is a usable
       setting rather than a way to sit alone. -->
  <SettingRow id="torrent.enc" hint={t('torrent.enc_hint')}>
    <div class="segmented">
      {#each ENCRYPTION_MODES as mode (mode.id)}
        <button
          class="segopt"
          class:sel={torrentPrefs.encryption === mode.id}
          onclick={() => onSetEncryption(mode.id)}
        >
          {t(mode.label)}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- The only large lever left on peer count, and it is measured rather
       than believed: of ~30 addresses one tracker's announce returned, 20–22
       never answered a SYN — peers behind NAT, which can only ever dial us.
       Public trackers, `numwant`, IPv6 and PEX were all measured and give
       nothing here.

       It carries a status line because the switch alone would be a claim:
       librqbit's forwarder reports to nobody, and a router with UPnP
       disabled swallows the request in silence. "On" and "working" are
       different facts, so the row says both. -->
  <SwitchRow
    id="torrent.port"
    hint={t('torrent.port_hint')}
    on={torrentPrefs.portForward}
    onclick={onTogglePortForward}
  >
    {#snippet more()}
        {#if portLine}
          <div class="setting-hint port-state" class:ok={torrent.portStatus?.state === 'mapped'}>
            {portLine}
          </div>
        {/if}
    {/snippet}
  </SwitchRow>

  <!-- **Which way out the swarm takes**, and a list rather than a switch
       because "past the VPN" is not always one interface: it is the one the
       machine would use with no tunnel *now*, and somebody with Wi-Fi and a
       cable may want the other. Auto is first and the default — the system's
       own choice, which is what every release before this one did.

       The line above the list says where the traffic goes right now, as the
       system answers it; the red line below says what leaving the VPN costs,
       and is shown only while it is being paid. -->
  <SettingRow id="torrent.route" hint={t('torrent.route_hint')} top>
    {#snippet more()}
      {#if routeLine}
        <div class="setting-hint">{routeLine}</div>
      {/if}
      {#if net.runRoute}
        <div class="setting-hint">{t('torrent.route_this_run')}</div>
      {/if}
      {#if exposed}
        <div class="link-error">{t('torrent.route_exposed')}</div>
      {/if}
    {/snippet}
    <div class="segmented vertical set-field">
      <button
        class="segopt"
        class:sel={routeNow.kind === 'auto'}
        onclick={() => onSetRoute({ kind: 'auto' })}
      >
        {t('torrent.route_auto')}
      </button>
      <button
        class="segopt"
        class:sel={routeNow.kind === 'direct'}
        disabled={!!net.view && !net.view.direct && routeNow.kind !== 'direct'}
        onclick={() => onSetRoute({ kind: 'direct' })}
      >
        {net.view?.direct
          ? t('torrent.route_direct_now', { name: ifaceLabel(net.view.direct) })
          : t('torrent.route_direct')}
      </button>
      {#each net.view?.interfaces ?? [] as iface (iface.name)}
        {@const route = { kind: 'iface', name: iface.name } as const}
        <button
          class="segopt"
          class:sel={sameRoute(routeNow, route)}
          onclick={() => onSetRoute(route)}
        >
          <Parts
            line={[
              `${iface.label}${iface.label !== iface.name ? ` (${iface.name})` : ''}`,
              iface.addr,
              iface.vpn ? t('torrent.route_vpn_tag') : null,
            ]}
            wrap
          />
        </button>
      {/each}
      {#if missingIface}
        <button class="segopt sel" disabled>
          {t('torrent.route_missing_row', { name: missingIface })}
        </button>
      {/if}
    </div>
  </SettingRow>

  <!-- The question asked at the first torrent of a run when the system route
       is a tunnel. A switch here because "remember" in that dialog is the
       only other way to turn it off, and there has to be a way back. -->
  <SwitchRow
    id="torrent.vpn_ask_setting"
    hint={t('torrent.vpn_ask_setting_hint')}
    on={torrentPrefs.vpnAsk}
    onclick={() => setVpnAsk(!torrentPrefs.vpnAsk)}
  />

  <!-- **The other control that decides where the traffic goes**, and a
       field rather than a list because the address is somebody's own — a
       VPN provider's SOCKS5 endpoint, a VPS — and there is nothing sensible
       to guess on their behalf. Written on leaving it, like the relay and the
       indexer above, and for the same reason: a half-typed host is a host,
       and this one costs the running torrent to apply.

       The hint carries what the proxy does *not* cover, because both halves
       are found the hard way otherwise — the DHT and the UDP trackers keep
       their own sockets, and BitTorrent inside a SOCKS5 tunnel is still
       plaintext BitTorrent, so a network filtering on the protocol rather
       than on the destination sees exactly what it saw before. -->
  <SettingRow id="torrent.proxy" hint={t('torrent.proxy_hint')}>
    {#snippet more()}
      <!-- Only the shape, and only for a value that cannot work at all:
           `http://…` is what people paste out of habit and librqbit takes
           SOCKS5 alone. Whether the proxy is *running* is the session's
           question, and it answers it by refusing to start. -->
      {#if !proxyOk}
        <div class="link-error">{t('torrent.proxy_bad')}</div>
      {/if}
    {/snippet}
    <SetField
      value={proxyVal}
      placeholder="socks5://127.0.0.1:1080"
      label={t('torrent.proxy')}
      onsave={saveProxy}
    />
  </SettingRow>
</div>

  <!-- **A setting rather than a question asked at the first torrent.** The
       player has to work with nothing configured, and stopping somebody who
       wants to watch an episode to ask about storage is a modal at the worst
       moment — qBittorrent asks because it *is* a download manager. What the
       default costs is discoverability: the cache directory is one the system
       may empty and nobody browses by hand, so the path is printed here in
       full and the folder button on the start screen opens it. -->
<div class="set-group">{t('sec.storage')}</div>
<div class="set-panel">
  <SettingRow id="torrent.dir" hint={t('torrent.dir_hint')}>
    {#snippet more()}
      {#if torrentDirDefault}
        <div class="setting-hint">{t('torrent.dir_default_note')}</div>
      {/if}
    {/snippet}
    {#snippet below()}
    <!-- **Shaped as a field with its action inside it**, rather than as a
         row of text with a button underneath. What it shows is a value that
         can be changed, which is what a field looks like — and the excluded
         folders' row, borrowed here first, is built for a *list*: short, and
         inset by an icon it needs to distinguish one entry from the next.
         There is one entry here and a label above it saying what it is. -->
    <div class="torrent-dir">
      <!-- The container is rtl so the ellipsis eats the head of the path
           rather than its tail — the meaningful part of a path is its last
           components — and `bdi` isolates the direction, or the slashes,
           being neutral characters, drift and "/Users/…" draws as "Users/…/". -->
      <span class="torrent-dir-path" title={torrentDir ?? ''}><bdi>{torrentDir ?? ''}</bdi></span>
      <!-- **Both actions belong to the field, so both sit in it.** This was a
           `.btn-outline` in `.link-actions` first — which is a dialog
           *footer*: full size, pushed to the bottom right, reading as the
           main action of the page rather than as an undo for one control.
           Beside the picker it is unmistakably about this path, and the pair
           needs no explanation of what it resets. One word for the same
           reason the delay stepper's reset is one: the noun is already in the
           label above, and a sentence here would squeeze the path.
           Quieter than the picker on purpose — choosing is the action, going
           back to the default is the correction. -->
      {#if !torrentDirDefault}
        <button
          class="torrent-dir-reset"
          onclick={async () => {
            await resetTorrentDir();
            await readTorrentDir();
          }}
        >
          {t('torrent.dir_reset')}
        </button>
      {/if}
      <button
        class="torrent-dir-pick"
        onclick={async () => {
          if (await pickTorrentDir()) await readTorrentDir();
        }}
      >
        {t('torrent.dir_change')}
      </button>
    </div>
    {/snippet}
  </SettingRow>

  <!-- Streaming a torrent writes the pieces to disk, so a few films fill
       a directory the viewer never chose to fill. -->
  <SettingRow id="torrent.cache_clear" hint={t('torrent.cache_hint')}>
    <button class="btn-danger" aria-label={t('torrent.cache_clear')} onclick={onClearTorrentCache}>
      {t('set.clear_action')}
    </button>
  </SettingRow>
</div>

<style>
  /* The key sits under the address as the second half of one setting. */
  .indexer {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* The look of `.link-input`, with the path's two actions inside it. The right
     side is the gap around the buttons; the left is the field's own 12px. */
  .torrent-dir {
    display: flex;
    align-items: center;
    /* Tighter than the 8px it was: this gap now also falls *between* the two
       chips, and at 8px they read as two separate offers rather than as one
       pair of actions belonging to the path beside them. */
    gap: 6px;
    padding: 4px 4px 4px 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
  }

  .torrent-dir-path {
    flex: 1;
    min-width: 0;
    /* Truncate the start, not the tail: for a path the meaningful part is its
       last components. Direction isolated by <bdi> in the markup. */
    direction: rtl;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13px;
  }

  /* Inner radius = outer minus the gap, the concentric rule a rounded
     box inside another rounded box has to obey or the two curves fight. */
  .torrent-dir-pick {
    flex: none;
    height: 28px;
    padding: 0 10px;
    border: none;
    border-radius: calc(var(--r1) - 4px);
    background: var(--fill);
    color: var(--fg);
    font-size: 13px;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .torrent-dir-pick:hover {
    background: var(--fill-hover);
    color: var(--fg);
  }

  /* The picker's twin, one step quieter: same box, no fill until the pointer
     arrives. Two filled chips side by side would be two equal offers, and they
     are not — one chooses, the other undoes. */
  .torrent-dir-reset {
    flex: none;
    height: 28px;
    padding: 0 9px;
    border: none;
    border-radius: calc(var(--r1) - 4px);
    background: transparent;
    color: var(--fg2);
    font-size: 13px;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .torrent-dir-reset:hover {
    background: var(--hover);
    color: var(--fg);
  }

  /* A live readout, not a second sentence of the hint: the colour of a state
     that is right once the router has confirmed the mapping. */
  .port-state.ok {
    color: var(--ok);
  }
</style>
