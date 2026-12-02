<script lang="ts">
  /// Getting into a room: who you are, create one, or the code of somebody
  /// else's. The order turns round when an invitation brought the code: then the
  /// button wanted is the one that uses it.
  import { tick, untrack } from 'svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import { invite } from '$lib/sync/link.svelte';
  import { codeFrom, initialOf, whoColor } from '$lib/sync/panel';
  import { CODE_LENGTH } from '$lib/sync/protocol';
  import { displayName, joinRoom, leaveRoom, setDisplayName, wire } from '$lib/sync/wire.svelte';

  /// Little height: what is done here comes before who does it.
  let { low = false }: { low?: boolean } = $props();

  /// How the viewer got here, not what is typed: a code entered by hand does not
  /// reorder the form under the cursor at its sixth character.
  let invited = $state(false);
  let code = $state('');
  let codeEl = $state<HTMLInputElement | null>(null);
  let inCode = $state(false);

  let name = $state(displayName());
  let naming = $state(displayName() === '');
  let nameEl = $state<HTMLInputElement | null>(null);

  // The invitation has been delivered the moment it is in hand: left set, it
  // would raise the panel again every time the viewer closed it. An effect,
  // because one may arrive with the panel open already.
  $effect(() => {
    if (!invite.code) return;
    code = invite.code;
    invite.code = '';
    invited = true;
  });

  // `autofocus` does nothing in Skathi. No keyboard is taken from a film that an
  // invitation found playing: there the button is the way.
  $effect(() => untrack(() => {
    if (!invited) codeEl?.focus();
  }));

  const ready = $derived(code.length === CODE_LENGTH);
  const connecting = $derived(wire.phase === 'connecting');
  const error = $derived(wire.error ? t(`sync.err_${wire.error}` as 'sync.err_no_room') : '');

  async function rename() {
    naming = true;
    await tick();
    nameEl?.focus();
  }

  function saveName() {
    setDisplayName(name);
    name = displayName();
    if (name) naming = false;
  }

  function create() {
    setDisplayName(name);
    joinRoom(null);
  }

  function join() {
    if (!ready || connecting) return;
    setDisplayName(name);
    joinRoom(code);
  }

  /// One field under six drawn cells, so that paste, undo and an input method
  /// are the field's own. The caret is kept at the end, where the marked cell is.
  function clean(el: HTMLInputElement) {
    code = codeFrom(el.value);
    if (el.value !== code) el.value = code;
    // What is typed next is a new attempt.
    if (wire.error) wire.error = null;
  }
</script>

{#if !low}{@render nameCard()}{/if}

{#if invited}
  <div class="entry-part">
    <div class="entry-h">{t('sync.invited')}</div>
    {@render cells()}
    {@render joinButton(true)}
  </div>
  <div class="entry-line"></div>
  {@render createButton(false)}
{:else}
  <div class="entry-part">
    {@render createButton(true)}
    {#if !low}<span class="entry-sub">{t('sync.create_hint')}</span>{/if}
  </div>
  <div class="entry-line"></div>
  <div class="entry-part">
    <div class="entry-h">{t('sync.have_code')}</div>
    {@render cells()}
    {@render joinButton(false)}
  </div>
{/if}

{#if low}{@render nameCard()}{/if}
<span class="entry-sub lines">{t('sync.lead')}</span>

{#snippet nameCard()}
  <div class="entry-name">
    <span class="entry-who" style="background: var(--who-{whoColor(name)})" aria-hidden="true">
      {#if initialOf(name)}{initialOf(name)}{:else}<Glyph name="people" size={20} />{/if}
    </span>
    {#if naming}
      <label class="entry-field">
        <span class="entry-sub">{t('sync.name_label')}</span>
        <input
          bind:this={nameEl}
        class="link-input entry-input"
          bind:value={name}
          placeholder={t('sync.name_ph')}
          maxlength="32"
          onblur={saveName}
          onkeydown={(e) => {
            if (e.key === 'Enter') saveName();
          }}
        />
      </label>
    {:else}
      <div class="entry-field">
        <span class="entry-sub">{t('sync.seen_as')}</span>
        <span class="entry-named">{name}</span>
      </div>
      <button class="btn-quiet" onclick={() => void rename()}>{t('sync.name_edit')}</button>
    {/if}
  </div>
{/snippet}

{#snippet cells()}
  <label class="cells" class:low>
    {#each { length: CODE_LENGTH } as _, i (i)}
      {#if i === CODE_LENGTH / 2}<span class="cells-dash" aria-hidden="true">–</span>{/if}
      <span class="cell" class:at={inCode && i === Math.min(code.length, CODE_LENGTH - 1)} aria-hidden="true">{code[i] ?? ''}</span>
    {/each}
    <input
      bind:this={codeEl}
      class="cells-input"
      value={code}
      aria-label={t('sync.join_label')}
      aria-invalid={wire.error === 'no_room'}
      autocapitalize="characters"
      spellcheck="false"
      onfocus={() => (inCode = true)}
      onblur={() => (inCode = false)}
      oninput={(e) => clean(e.currentTarget)}
      onkeydown={(e) => {
        if (e.key === 'Enter') join();
        else if (['ArrowLeft', 'ArrowUp', 'Home'].includes(e.key)) e.preventDefault();
      }}
    />
  </label>
  {#if error}
    <div class="entry-error" role="alert"><Glyph name="warn" size={16} /><span>{error}</span></div>
  {/if}
{/snippet}

{#snippet createButton(primary: boolean)}
  <button class="entry-wide" class:primary class:btn-fill={!primary} disabled={connecting} onclick={create}>
    {connecting && !ready ? t('sync.connecting') : t(invited ? 'sync.create_own' : 'sync.create')}
  </button>
{/snippet}

{#snippet joinButton(primary: boolean)}
  {#if connecting}
    <div class="entry-two">
      <button class="entry-wide btn-fill" disabled>{t('sync.connecting')}</button>
      <button class="btn-quiet" onclick={() => leaveRoom()}>{t('subs.cancel')}</button>
    </div>
  {:else}
    <button class="entry-wide" class:primary class:btn-fill={!primary} disabled={!ready} onclick={join}>{t('sync.go')}</button>
  {/if}
{/snippet}

<style>
  .entry-name {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px;
    border-radius: var(--r2);
    background: var(--card);
  }

  .entry-who {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    color: #fff;
    font-size: 16px;
    font-weight: 600;
  }

  .entry-field {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .entry-named {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .link-input.entry-input {
    margin: 4px 0 0;
    min-height: 34px;
    padding: 6px 10px;
  }

  .entry-sub {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  /* The lead's sentences, each on a line of its own (the dictionary's line breaks). */
  .entry-sub.lines {
    white-space: pre-line;
  }

  .entry-part {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .entry-h {
    font-weight: 600;
  }

  .entry-line {
    height: 1px;
    background: var(--line);
  }

  .entry-wide {
    width: 100%;
    min-height: 40px;
    text-align: center;
  }

  .entry-wide:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .entry-two {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .cells {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .cell {
    flex: 1 1 0;
    min-width: 0;
    height: 48px;
    display: grid;
    place-items: center;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    font-size: 21px;
    font-weight: 600;
  }

  .cell.at {
    border-color: var(--accent-hi);
    box-shadow: inset 0 0 0 1px var(--accent-hi);
  }

  .cells-dash {
    flex: none;
    color: var(--fg3);
  }

  /* Over the cells and not drawn: what is in it is drawn by them. */
  .cells-input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: text;
  }

  .entry-error {
    display: flex;
    gap: 8px;
    color: var(--error);
    font-size: 13px;
    line-height: 18px;
  }

  .cells.low .cell {
    height: 38px;
    font-size: 18px;
  }
</style>
