<script lang="ts">
  /// Watching together: a panel beside the film. Nothing is dimmed and nothing
  /// is modal: the picture outside plays and pauses as it does without it, the
  /// control bar stays in reach, and Escape or the cross puts it away.
  ///
  /// One panel with two faces, because to the viewer it is one thing, "watch
  /// together": getting into a room (RoomEntry), and the room they are in. Where
  /// it stands is `roomFit`, what it says is `sync/panel.ts`.
  ///
  /// The room *server* is deliberately not here: a field with one answer in front
  /// of the two controls that matter. It is in the settings, and this only points
  /// there when the address turns out to be wrong.
  import { onMount } from 'svelte';
  import RoomEntry from '$lib/components/RoomEntry.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import { bars } from '$lib/bars.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { blockContextMenu } from '$lib/dom';
  import { endOfFile } from '$lib/endscreen.svelte';
  import { formatTime } from '$lib/format';
  import { joinList, t } from '$lib/i18n.svelte';
  import { onboarding } from '$lib/onboarding.svelte';
  import { openFileDialog } from '$lib/open.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { parts, plainLine } from '$lib/parts';
  import { player } from '$lib/player.svelte';
  import { roomFit } from '$lib/room-fit';
  import { backToRoom, keepOwnToSelf, retryOpen, showOwnToRoom, sync } from '$lib/sync/apply.svelte';
  import {
    appVersion,
    awaited,
    contentKey,
    faceOf,
    initialOf,
    inviteLink,
    lateMembers,
    lengths,
    memberActions,
    memberState,
    whoColor,
    type MemberAction,
    type MemberTag,
  } from '$lib/sync/panel';
  import { formatCode, type Member, type RoomRules } from '$lib/sync/protocol';
  import { parseLink, type LinkWord } from '$lib/sync/quality';
  import { keepWaiting, leaveRoom, makeHost, relayUrl, setRoomRules, wire } from '$lib/sync/wire.svelte';
  import { fmtSize } from '$lib/units';

  let { onclose }: { onclose: () => void } = $props();

  const fit = $derived(
    roomFit(bars.windowW, bars.windowPx, chrome.topBarPx, bars.reach, bars.insetX, endOfFile.hint !== null),
  );
  const face = $derived(faceOf(wire.phase, wire.room));

  // What stands at the window's right edge makes room: the skip button, the
  // torrent readout, the end screen.
  $effect(() => {
    bars.side = fit.side;
    bars.sideLow = fit.sideLow;
    overlays.roomCovers = fit.sheet;
  });
  onMount(() => {
    // A press outside gives the keyboard back to the player: a field of the
    // panel would go on taking its keys.
    const onPress = (e: PointerEvent) => {
      const held = document.activeElement as HTMLElement | null;
      if (held?.closest('.roompanel input') && !(e.target as HTMLElement | null)?.closest('.roompanel')) held.blur();
      // A member's menu goes with a press anywhere but on it or its button.
      if (menuFor !== null && !(e.target as HTMLElement | null)?.closest('.who-menu, .who-more')) menuFor = null;
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      bars.side = bars.sideLow = 0;
      overlays.roomCovers = false;
      chrome.chipHover = false;
    };
  });

  /// Which button last copied, not merely *that* something did.
  let copied = $state<'code' | 'link' | null>(null);
  // The name this player reached the relay by: the built-in relay has two (`mirror.ts`).
  const link = $derived(inviteLink(wire.via || relayUrl(), wire.room));

  async function copy(what: 'code' | 'link', text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = what;
      // Only if it is still this one: pressing the other button in the meantime
      // moves the label there.
      setTimeout(() => {
        if (copied === what) copied = null;
      }, 1600);
    } catch {
      // The clipboard may refuse; the code is on screen in full either way.
      showOsd(text);
    }
  }

  /// There is more below, and the way to it (as ScrollFade's own).
  let more = $state(false);
  function page(e: MouseEvent) {
    const box = (e.currentTarget as HTMLElement).parentElement?.querySelector('.room-body');
    box?.scrollBy({ top: box.clientHeight * 0.8, behavior: 'smooth' });
  }

  // ---- what it is watching ----

  /// Deliberately not the raw title for a hidden file: that is the whole point
  /// of hiding it.
  const watching = $derived.by(() => {
    const content = wire.timeline.content;
    if (!content) return null;
    if (content.kind === 'hidden') return { title: t('sync.hidden'), note: t('sync.hidden_note') };
    return { title: content.title, note: '' };
  });

  /// Its length and size: the parts of a line (`Parts`), none when the length is not known.
  const fileMeta = $derived.by((): string[] => {
    const c = wire.timeline.content;
    if (c?.kind !== 'file' || !c.duration) return [];
    return parts(formatTime(c.duration), c.size ? fmtSize(c.size) : null);
  });

  const otherFile = $derived(
    sync.match === 'mismatch' &&
      sync.keptFor !== contentKey(wire.timeline.content) &&
      !sync.opening &&
      !sync.failed &&
      !sync.own,
  );

  /// The room's film by name, for the lines that set it against this viewer's.
  const roomTitle = $derived(watching?.title ?? t('sync.nothing'));

  /// "Back to the room's film": a local film nobody can send is picked by the
  /// viewer, as on joining.
  async function goBack() {
    if (!(await backToRoom())) void openFileDialog();
  }

  // ---- whom it stopped waiting for ----

  const late = $derived(lateMembers(wire.members, wire.me));

  /// What a member was doing, as the end of "playing without X: …".
  function whyOf(tag: MemberTag): string {
    switch (tag) {
      case 'opening':
        return t('sync.why_opening');
      case 'resolving':
        return t('sync.why_resolving');
      case 'no-peers':
        return t('sync.why_no_peers');
      case 'no-connect':
        return t('sync.why_no_connect');
      case 'slow':
        return t('sync.why_slow');
      default:
        return t('sync.why_loading');
    }
  }
  /// The same length under the same name is not worth a word: it is this
  /// viewer's own file, or as good as.
  const verdict = $derived.by(() => {
    const c = wire.timeline.content;
    if (!c || c.kind === 'hidden' || sync.match === 'unknown' || otherFile) return '';
    if (sync.match === 'rip' && c.title === player.mediaTitle) return '';
    return t(`sync.match_${sync.match}` as 'sync.match_exact');
  });

  const twoLengths = $derived(lengths(wire.timeline.content, player.duration));
  /// The room is on a file that cannot be sent, and there is nothing open here.
  const noCopy = $derived(sync.unopenable?.kind === 'file' && !player.hasFile);

  // ---- who it waits for ----

  const wait = $derived(awaited(wire.waitingFor, wire.me));
  const waitTitle = $derived.by(() => {
    if (wait.me && !wait.names.length) return t('sync.waiting_you');
    const count = wire.waiting.length;
    if (count === 1) return t('sync.waiting_one', { name: wait.names[0] || t('sync.anon') });
    return t('sync.waiting_many', { count });
  });
  const waitNames = $derived.by(() => {
    if (wire.waiting.length < 2) return '';
    const names = wait.names.map((n) => n || t('sync.anon'));
    if (wait.me) names.unshift(t('sync.you'));
    if (wait.more) names.push(t('sync.more', { count: wait.more }));
    return joinList(names);
  });

  // ---- the members ----

  /// Our own row reads the verdict from here rather than from the relay's echo.
  /// Nothing while alone: a figure about keeping in step with nobody reads as a
  /// warning.
  function linkOf(m: Member): LinkWord | null {
    if (wire.members.length < 2) return null;
    return m.id === wire.me ? wire.link : parseLink(m.link);
  }

  /// A member's second line, as its parts (`Parts`): their status and nothing else — none, the
  /// readiness, or the link and our ping. Which player they run is in the row's tooltip (`tipOf`).
  function lineOf(m: Member, word: LinkWord | null): string[] {
    // What they said before their connection went is not what they are doing.
    if (m.away) return [];
    if (!word) return m.ready && !m.reason ? [t('sync.ready')] : [];
    const text = t(`sync.link_${word.replace('-', '_')}` as 'sync.link_good');
    return m.id === wire.me && wire.net ? [text, t('sync.ping', { rtt: wire.net.rtt })] : [text];
  }

  /// Only somebody else's: this viewer knows what they run.
  function appText(m: Member): string[] {
    if (m.id === wire.me) return [];
    const app = appVersion(m.app);
    if (!app) return [];
    return ['version' in app ? t('sync.app_version', { version: app.version }) : app.other];
  }

  /// The row's tooltip, drawn as text (the line's separator is a character there): the status, the
  /// player they run, and our own round trip.
  function tipOf(m: Member, line: string[]): string {
    return [
      plainLine(line),
      ...appText(m),
      m.id === wire.me && wire.net ? t('sync.link_rtt', wire.net) : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  // ---- what the host may do about a member ----

  /// Whose "⋯" menu is open, by member id.
  let menuFor = $state<string | null>(null);

  function actionsOf(m: Member): MemberAction[] {
    if (face !== 'room') return [];
    return memberActions(m, { id: wire.me, host: wire.isHost }, (cap) => wire.can(cap));
  }

  /// Any row has a menu: every row then keeps the button's place, so the statuses stand in one column.
  const anyActions = $derived(wire.members.some((m) => actionsOf(m).length > 0));

  // A menu whose member left, or whose actions went (the role was handed over), closes.
  $effect(() => {
    const open = wire.members.find((m) => m.id === menuFor);
    if (menuFor !== null && (!open || actionsOf(open).length === 0)) menuFor = null;
  });

  function act(action: MemberAction, id: string) {
    menuFor = null;
    if (action === 'host') makeHost(id);
    else keepWaiting(id);
  }

  /// The menu's keys are the menu's, never the player's: Space and Enter press
  /// the focused item (Space is pause to the window), the arrows move between
  /// items (volume to the window), Escape closes it and gives the focus back to
  /// its button, before the panel hears it.
  function menuKey(e: KeyboardEvent, id: string) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.stopPropagation();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button')];
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === 'Home' ? 0
        : e.key === 'End' ? items.length - 1
        : at < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
        : (at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      items[next].focus();
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    menuFor = null;
    [...document.querySelectorAll<HTMLButtonElement>('.who-more')].find((el) => el.dataset.member === id)?.focus();
  }

  /// The first row takes the focus when the menu opens, so the keys reach it.
  function focusFirst(node: HTMLElement) {
    node.querySelector<HTMLButtonElement>('button')?.focus();
  }

  const ACTIONS = {
    host: 'sync.make_host',
    wait: 'sync.keep_waiting',
  } as const satisfies Record<MemberAction, string>;

  const TAGS = {
    loading: 'sync.loading_badge',
    opening: 'sync.badge_opening',
    resolving: 'sync.badge_resolving',
    'no-peers': 'sync.badge_no_peers',
    'no-connect': 'sync.badge_no_connect',
    slow: 'sync.badge_slow',
    failed: 'sync.badge_failed',
    unopenable: 'sync.badge_unopenable',
    elsewhere: 'sync.badge_elsewhere',
    away: 'sync.badge_away',
  } as const satisfies Record<NonNullable<MemberTag>, string>;
</script>

<!-- A double click in here is not the picture's. -->
<div
  class="roompanel afloat"
  class:sheet={fit.sheet}
  class:low={fit.low}
  class:under={overlays.menu !== null}
  class:flat={chrome.sheetOpen}
  class:raised={onboarding.active}
  style="top: {fit.top}px; right: {fit.inset}px; width: {fit.width}px; max-height: calc(100% - {fit.top + fit.bottom}px)"
  role="dialog"
  aria-label={t('sync.title')}
  tabindex="-1"
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={blockContextMenu}
  onmouseenter={() => (chrome.chipHover = true)}
  onmouseleave={() => (chrome.chipHover = false)}
>
  {#if face === 'entry'}
    <div class="room-head">
      <span class="room-title">{t('sync.title')}</span>
      {@render close()}
    </div>
    <div class="room-scroll" class:more>
      <div class="room-body">
        <RoomEntry low={fit.low} />
        <ScrollFade bare bind:more={more} />
      </div>
      {@render arrow()}
    </div>
  {:else}
    <div class="room-head">
      <span class="room-code" data-selectable aria-label={t('sync.join_label')}>{formatCode(wire.room)}</span>
      {#if fit.low}{@render copies()}{/if}
      {@render close()}
    </div>
    {#if !fit.low}<div class="room-copies">{@render copies()}</div>{/if}

    <div class="room-scroll" class:more>
      <div class="room-body">
        {#if face === 'lost'}
          <div class="note" role="status">
            <span class="spin" aria-hidden="true"></span>
            <div class="note-text">
              <b>{t('sync.lost')}</b>
              {#if player.hasFile}<span>{t('sync.lost_hint')}</span>{/if}
              {#if wire.error}<span>{t(`sync.err_${wire.error}` as 'sync.err_no_room')}</span>{/if}
            </div>
          </div>
        {:else}
          <!-- This viewer's own film, which the room is not watching: first the
               question, for somebody who may change the room's film, then the
               standing line with the way back. -->
          {#if sync.own && sync.asking}
            <div class="note wait" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text">
                <b>{t('sync.ask')}</b>
                <span>{t('sync.ask_hint', { title: roomTitle })}</span>
                {#if sync.cannotOpen.length}<span>{t('sync.cannot_open', { names: joinList(sync.cannotOpen) })}</span>{/if}
                <div class="note-acts">
                  <button class="btn-fill room-sm" onclick={showOwnToRoom}>{t('sync.show_everyone')}</button>
                  <button class="btn-quiet room-sm" onclick={keepOwnToSelf}>{t('sync.just_me')}</button>
                </div>
              </div>
            </div>
          {:else if sync.own}
            <div class="note wait" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text">
                <b>{t('sync.elsewhere')}</b>
                <span>{t('sync.elsewhere_room', { title: roomTitle })}</span>
                <div class="note-acts">
                  {#if wire.timeline.content}
                    <button class="btn-fill room-sm" onclick={() => void goBack()}>{t('sync.back_to_room')}</button>
                  {/if}
                  {#if wire.mayDrive}
                    <button class="btn-quiet room-sm" onclick={showOwnToRoom}>{t('sync.show_everyone')}</button>
                  {/if}
                </div>
              </div>
            </div>
          <!-- A failure stands rather than fades: the window is empty while the
               room plays on, and nothing retries it by itself (`retryOpen`). -->
          {:else if sync.failed}
            <div class="note bad" role="status">
              <Glyph name="warn" size={18} />
              <div class="note-text">
                <b>{t('sync.open_failed')}</b>
                {#if sync.failedReason}<span>{sync.failedReason}</span>{/if}
                <div class="note-acts"><button class="btn-fill room-sm" onclick={retryOpen}>{t('sync.retry')}</button></div>
              </div>
            </div>
          {:else if sync.opening}
            <div class="note" role="status">
              <span class="spin" aria-hidden="true"></span>
              <div class="note-text"><b>{t('sync.opening')}</b></div>
            </div>
          {:else if noCopy}
            <div class="note wait" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text">
                <b>{t('sync.local_note')}</b>
                {#if fileMeta.length}<Parts line={fileMeta} wrap />{/if}
                <div class="note-acts">
                  <button class="btn-fill room-sm" onclick={() => void openFileDialog()}>{t('start.open')}</button>
                </div>
              </div>
            </div>
          {:else if otherFile}
            <div class="note wait" role="status">
              <Glyph name="warn" size={18} />
              <div class="note-text">
                <b>{t('sync.other_file')}</b>
                <span>
                  {twoLengths
                    ? t('sync.other_lengths', { room: formatTime(twoLengths.room), mine: formatTime(twoLengths.mine) })
                    : t('sync.match_mismatch')}
                </span>
                <div class="note-acts">
                  {#if wire.timeline.content?.kind === 'file'}
                    <button class="btn-fill room-sm" onclick={() => void openFileDialog()}>{t('sync.pick_other')}</button>
                  {/if}
                  <button class="btn-quiet room-sm" onclick={() => (sync.keptFor = contentKey(wire.timeline.content))}>
                    {t('sync.keep_mine')}
                  </button>
                </div>
              </div>
            </div>
          {/if}

          {#if wire.waiting.length}
            <div class="note wait" role="status">
              <Glyph name="clock" size={18} />
              <div class="note-text">
                <b>{waitTitle}</b>
                {#if waitNames}<span>{waitNames}</span>{/if}
                <span>{t('sync.waiting_hint')}</span>
              </div>
            </div>
          {/if}
          <!-- The room went on without somebody (`Member.late`): said, with why,
               and the host may ask it to wait again. -->
          {#each late as m (m.id)}
            <div class="note wait" role="status">
              <Glyph name="clock" size={18} />
              <div class="note-text">
                <b>{t('sync.late_one', { name: m.name || t('sync.anon'), reason: whyOf(memberState(m, null).tag) })}</b>
                <span>{t('sync.late_hint')}</span>
                {#if wire.isHost && wire.can('wait')}
                  <div class="note-acts">
                    <button class="btn-quiet room-sm" onclick={() => keepWaiting(m.id)}>{t('sync.keep_waiting')}</button>
                  </div>
                {/if}
              </div>
            </div>
          {/each}
          {#if wire.error}
            <div class="note bad" role="status">
              <Glyph name="warn" size={18} />
              <div class="note-text"><span>{t(`sync.err_${wire.error}` as 'sync.err_no_room')}</span></div>
            </div>
          {/if}
        {/if}

        <!-- Nothing playing is a plain line, not a card: on a card with its tile it looked like a button
             that did nothing (the owner, beta.67). Both are one height, so what follows does not move
             when a film arrives. -->
        <div class="room-now" class:idle={!watching}>
          <span class="room-now-mark"><Glyph name="film" size={22} /></span>
          <div class="room-now-text">
            {#if watching}
              <span class="room-sub">{t('sync.watching')}</span>
              <span class="room-now-title">{watching.title}</span>
              {#if watching.note}<span class="room-sub">{watching.note}</span>{/if}
              {#if verdict}<span class="room-verdict {sync.match}">{verdict}</span>{/if}
            {:else}
              <span class="room-now-title">{t('sync.nothing')}</span>
              <span class="room-sub">{t('sync.nothing_hint')}</span>
            {/if}
          </div>
        </div>

        <div class="room-people" class:stale={face === 'lost'}>
          <div class="room-h quiet"><span>{t('sync.people')}</span><span class="room-count">{wire.members.length || ''}</span></div>
          <ul>
            <!-- Joined, and the room's list not here yet: a row's shape where the row will be. -->
            {#if !wire.members.length}
              <li class="room-person room-skel" aria-hidden="true"><span class="who"></span><span class="skel-line"></span></li>
            {/if}
            {#each wire.members as member (member.id)}
              {@const word = linkOf(member)}
              {@const state = memberState(member, word)}
              {@const line = lineOf(member, word)}
              {@const tip = tipOf(member, line)}
              {@const actions = actionsOf(member)}
              <!-- The right edge is the status, then the "⋯" of what the host may do about this member
                   (the owner's variant B): never hidden, only quiet until the row is pointed at. -->
              <li class="room-person" data-tip={tip || undefined}>
                <span class="who" style="background: var(--who-{whoColor(member.id)})" aria-hidden="true">
                  {#if initialOf(member.name)}{initialOf(member.name)}{:else}<Glyph name="people" size={18} />{/if}
                  <span class="who-dot {state.dot}"></span>
                </span>
                <span class="who-text">
                  <span class="who-top">
                    <span class="who-name">{member.name || t('sync.anon')}</span>
                    {#if member.id === wire.host}<span class="tag">{t('sync.host_badge')}</span>{/if}
                    {#if member.id === wire.me}<span class="tag">{t('sync.you')}</span>{/if}
                  </span>
                  {#if line.length}<span class="room-sub"><Parts {line} wrap /></span>{/if}
                </span>
                {#if state.late}
                  <span class="tag bad" data-tip={t('sync.late_hint')}>{t('sync.badge_late')}</span>
                {:else if state.tag}
                  <span class="tag {state.tag === 'failed' || state.tag === 'unopenable' ? 'bad' : 'wait'}">
                    {t(TAGS[state.tag])}
                  </span>
                {:else}
                  <span class="who-ok" role="img" aria-label={t('sync.ready')} data-tip={t('sync.ready')}>
                    <Glyph name="check" size={16} />
                  </span>
                {/if}
                {#if actions.length}
                  <button
                    class="iconbtn sm who-more"
                    class:open={menuFor === member.id}
                    data-member={member.id}
                    data-tip={t('sync.member_menu')}
                    aria-label={t('sync.member_menu_of', { name: member.name || t('sync.anon') })}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === member.id}
                    onclick={() => (menuFor = menuFor === member.id ? null : member.id)}
                  >
                    <Glyph name="dots" size={16} />
                  </button>
                  {#if menuFor === member.id}
                    <div class="who-menu" role="menu" tabindex="-1" use:focusFirst onkeydown={(e) => menuKey(e, member.id)}>
                      {#each actions as action (action)}
                        <button class="menu-item" role="menuitem" onclick={() => act(action, member.id)}>{t(ACTIONS[action])}</button>
                      {/each}
                    </div>
                  {/if}
                {:else if anyActions}
                  <span class="who-more-slot" aria-hidden="true"></span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>

        <!-- The room's own rules, all three the host's. A guest sees them
             read-only: they describe the room the guest is in. -->
        <div class="room-rules" class:stale={face === 'lost'}>
          <div class="room-h"><span>{t('sync.rules')}</span></div>
          {@render rule('hostOnly', t('sync.host_only_label'), t('sync.host_only_hint'), wire.hostOnly)}
          {@render rule('shareAudio', t('sync.share_audio'), t('sync.share_audio_hint'), wire.shareAudio)}
          {@render rule('shareSubs', t('sync.share_subs'), t('sync.share_subs_hint'), wire.shareSubs)}
          {#if face === 'room' && !wire.isHost}<p class="room-sub">{t('sync.rules_guest')}</p>{/if}
          <!-- Only with somebody to be out of step with. -->
          {#if face === 'room' && wire.members.length > 1 && Number.isFinite(wire.uncertainty)}
            <p class="room-sub">{t('sync.clock', { ms: Math.round(wire.uncertainty) })}</p>
          {/if}
        </div>

        {#if fit.low}<div class="room-foot inside">{@render leave()}</div>{/if}
        <ScrollFade bare bind:more={more} />
      </div>
      {@render arrow()}
    </div>
    {#if !fit.low}<div class="room-foot">{@render leave()}</div>{/if}
  {/if}
</div>

{#snippet arrow()}
  {#if more}
    <button class="room-more" tabindex="-1" aria-hidden="true" onclick={page}>
      <svg viewBox="0 0 16 16"><path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
  {/if}
{/snippet}

{#snippet close()}
  <button class="iconbtn room-x" data-tip={t('set.close')} aria-label={t('bar.close')} onclick={onclose}>
    <Glyph name="cross" size={16} />
  </button>
{/snippet}

{#snippet copies()}
  {#if link}
    <button
      class="primary room-copy"
      data-tip={fit.low ? t('sync.copy_link') : undefined}
      aria-label={t('sync.copy_link')}
      onclick={() => copy('link', link)}
    >
      <Glyph name={copied === 'link' ? 'check' : 'link'} size={15} />
      {#if !fit.low}{copied === 'link' ? t('sync.copied') : t('sync.copy_link')}{/if}
    </button>
  {/if}
  <button
    class="btn-fill room-copy"
    data-tip={t('sync.copy_code')}
    aria-label={t('sync.copy_code')}
    onclick={() => copy('code', formatCode(wire.room))}
  >
    <Glyph name={copied === 'code' ? 'check' : 'copy'} size={15} />
    {#if !fit.low}{copied === 'code' ? t('sync.copied') : t('sync.code')}{/if}
  </button>
{/snippet}

{#snippet leave()}
  <button
    class="btn-danger"
    onclick={() => {
      leaveRoom();
      onclose();
    }}>{t('sync.leave')}</button
  >
{/snippet}

{#snippet rule(key: keyof RoomRules, label: string, hint: string, on: boolean)}
  <div class="room-rule">
    <div class="room-rule-text">
      <span class="room-rule-label">{label}</span>
      {#if !fit.low}<span class="room-sub">{hint}</span>{/if}
    </div>
    <button
      class="switch"
      class:on
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={!wire.isHost}
      onclick={() => setRoomRules({ [key]: !on })}
    >
      <span class="switch-knob"></span>
    </button>
  </div>
{/snippet}

<style>
  .roompanel {
    position: absolute;
    /* Over the control bar's scrim and everything that stands on the picture,
       under the context menu and the dialogs. */
    z-index: 21;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--sheet);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: var(--r3);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 14px;
    line-height: 20px;
    outline: none;
    animation: room-in 0.16s ease;
  }

  /* A panel of the control bar opens over this one, and the bar has no z-index
     of its own: later in the page, it is over what has none. One of the two
     blurs is enough. */
  .roompanel.under {
    z-index: auto;
    backdrop-filter: none;
  }

  .roompanel.flat {
    backdrop-filter: none;
  }

  /* Onboarding's shield is 40 to 43, and an invitation may arrive under it. */
  .roompanel.raised {
    z-index: 60;
  }

  .room-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 12px 8px 20px;
  }

  .room-title {
    flex: 1;
    min-width: 0;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  .room-code {
    flex: 1;
    min-width: 0;
    font-size: 28px;
    line-height: 34px;
    font-weight: 600;
    letter-spacing: 0.08em;
    white-space: nowrap;
    user-select: text;
    -webkit-user-select: text;
  }

  .room-copies {
    flex: none;
    display: flex;
    gap: 8px;
    padding: 0 20px 14px;
  }

  button.room-copy {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 34px;
    padding: 4px 14px;
    font-size: 13.5px;
    white-space: nowrap;
  }

  .low .room-head {
    padding: 8px 8px 6px 14px;
  }

  .low .room-code {
    font-size: 20px;
    line-height: 28px;
  }

  .low button.room-copy {
    width: 32px;
    min-height: 32px;
    padding: 0;
  }

  .room-scroll {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* A mask and not the sheet's colour: the panel is see-through, and paint on it
     is a darker band over a bright picture. */
  .more .room-body {
    -webkit-mask-image: linear-gradient(to top, transparent 12px, #000 56px);
    mask-image: linear-gradient(to top, transparent 12px, #000 56px);
  }

  .room-more {
    position: absolute;
    bottom: 0;
    left: 50%;
    display: grid;
    place-items: end center;
    width: 48px;
    height: 26px;
    padding: 0 0 5px;
    color: var(--fg2);
    cursor: pointer;
    transform: translateX(-50%);
  }

  .room-more svg {
    display: block;
    width: 15px;
    height: 15px;
  }

  .room-more:hover {
    color: var(--fg);
  }

  .room-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 2px 20px 18px;
  }

  /* The children keep their height: the box scrolls, it does not squeeze. */
  .room-body > :global(*) {
    flex: none;
  }

  .low .room-body {
    gap: 10px;
    padding: 2px 14px 12px;
  }

  .note-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
    line-height: 18px;
    color: var(--fg2);
    overflow-wrap: anywhere;
  }

  .note-text b {
    color: var(--fg);
    font-weight: 500;
    font-size: 14px;
    line-height: 20px;
  }

  .note-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }

  button.room-sm {
    min-height: 30px;
    padding: 4px 12px;
    font-size: 13px;
  }

  .spin {
    flex: none;
    width: 18px;
    height: 18px;
    border: 2px solid var(--line-hi);
    border-top-color: var(--accent-hi);
    border-radius: 50%;
    animation: room-spin 0.9s linear infinite;
  }

  .room-sub {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
    margin: 0;
    overflow-wrap: anywhere;
  }

  .room-now {
    display: flex;
    gap: 12px;
    align-items: center;
    min-height: 66px;
    padding: 12px;
    border-radius: var(--r2);
    background: var(--card);
  }

  /* Nothing playing: the same place, as a remark. */
  .room-now.idle {
    background: transparent;
    padding-left: 0;
    padding-right: 0;
  }

  .room-now.idle .room-now-mark {
    width: 30px;
    background: transparent;
    color: var(--fg3);
  }

  .room-now.idle .room-now-title {
    color: var(--fg2);
    font-weight: 400;
  }

  .room-now-mark {
    flex: none;
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg2);
  }

  .room-now-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  /* A title can be a release's name: two lines of it, and the rest is cut. */
  .room-now-title {
    font-weight: 500;
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }

  .room-verdict {
    font-size: 12.5px;
    line-height: 17px;
    color: var(--fg2);
  }

  .room-verdict.exact {
    color: var(--ok);
  }

  .room-verdict.mismatch {
    color: var(--warn);
  }

  .room-h {
    display: flex;
    justify-content: space-between;
    margin-bottom: 4px;
    font-weight: 600;
  }

  .room-count {
    color: var(--fg3);
    font-weight: 400;
  }

  /* A heading over a list, not a control: the quiet small words of a settings group. */
  .room-h.quiet {
    color: var(--fg3);
    font-size: 12.5px;
    font-weight: 500;
    line-height: 16px;
  }

  .room-person.room-skel .who {
    background: var(--fill);
  }

  .skel-line {
    width: 40%;
    height: 12px;
    border-radius: 6px;
    background: var(--fill);
  }

  .room-people ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .room-people.stale,
  .room-rules.stale {
    opacity: 0.75;
  }

  .room-person {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 5px 0;
  }

  .low .room-person {
    min-height: 40px;
    padding: 3px 0;
  }

  .who {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    color: #fff;
    font-size: 14px;
    font-weight: 600;
  }

  .who-dot {
    position: absolute;
    right: -1px;
    bottom: -1px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid rgb(var(--sheet-rgb));
  }

  .who-dot.good {
    background: var(--ok);
  }

  .who-dot.fair {
    background: var(--warn);
  }

  .who-dot.poor {
    background: var(--error);
  }

  .who-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .who-top {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .who-name {
    min-width: 0;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .who-ok {
    flex: none;
    color: var(--ok);
  }

  /* Quiet, never gone: the place stays, so every row's status stands in the same column. */
  .who-more {
    margin-left: -6px;
    opacity: 0.35;
    transition: opacity 0.12s ease;
  }

  .room-person:hover .who-more,
  .room-person:focus-within .who-more,
  .who-more.open {
    opacity: 1;
  }

  /* No pointer to point with: the button stays at its full strength. */
  @media (hover: none) {
    .who-more {
      opacity: 1;
    }
  }

  .who-more-slot {
    flex: none;
    width: 28px;
    margin-left: -6px;
  }

  .who-menu {
    position: absolute;
    top: calc(100% - 6px);
    right: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    min-width: 180px;
    padding: 5px;
    border-radius: var(--r2);
    /* --plate is translucent in the glass themes, and the row under the menu
       read through it; the sheet colour under it keeps its tint and stops that. */
    background: linear-gradient(var(--plate), var(--plate)), rgb(var(--sheet-rgb));
    border: 1px solid var(--plate-line);
    box-shadow: var(--shade);
    outline: none;
  }

  .who-menu .menu-item {
    white-space: nowrap;
  }

  @media (prefers-reduced-motion: reduce) {
    .who-more {
      transition: none;
    }
  }

  .room-rules {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }

  .room-rules .room-h {
    margin-bottom: 0;
  }

  .room-rule {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .room-rule-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .room-rule .switch {
    margin-top: 0;
  }

  .room-rule .switch:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .room-foot {
    flex: none;
    display: flex;
    padding: 12px 20px;
    border-top: 1px solid var(--line);
  }

  .room-foot.inside {
    padding: 10px 0 0;
  }

  @keyframes room-in {
    from {
      opacity: 0;
      transform: translateX(8px);
    }
  }

  @keyframes room-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .roompanel {
      animation: none;
    }
  }
</style>
