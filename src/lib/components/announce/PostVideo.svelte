<script lang="ts">
  /// A video in a post. Nothing loads until the poster is pressed; then the
  /// sources are tried in the order the feed lists them, and the first that
  /// plays wins.
  ///
  /// - **YouTube** plays inside the site's `/embed` page (youtube-nocookie):
  ///   embedded straight from the app's own origin, WKWebView sends no Referer
  ///   and YouTube answers with error 153. The page reports back by
  ///   `postMessage`; an error, or nothing within `WAIT_MS`, moves on.
  /// - **A file** plays in `<video>` by range requests from the host. Its
  ///   subtitles are fetched by the host and handed over as blob `<track>`s, so
  ///   the page needs no CORS; the viewer's language is the default track.
  import { announce, mediaUrl } from '$lib/announce.svelte';
  import type { Block, Lang, Source } from '$lib/announce/feed';
  import { EMBED_ORIGIN, EMBED_URL } from '$lib/announce/hosts';
  import { t } from '$lib/i18n.svelte';
  import Thumb from './Thumb.svelte';

  type Video = Extract<Block, { type: 'video' }>;
  interface Props {
    block: Video;
    lang: Lang;
    title: string;
    /// The viewer pressed play: the post stops counting down, the film pauses.
    onstart: () => void;
  }
  let { block, lang, title, onstart }: Props = $props();

  /// How long YouTube's page may stay silent before the next source is tried.
  const WAIT_MS = 8000;
  const LANG_NAMES: Record<Lang, string> = { en: 'English', ru: 'Русский', zh: '中文' };

  let index = $state(-1);
  let failed = $state(false);
  let tracks = $state<{ lang: Lang; url: string }[]>([]);
  const source = $derived<Source | null>(index >= 0 ? (block.sources[index] ?? null) : null);

  /// A debug build pointed at a local feed may serve the wrapper itself.
  const embedBase = $derived(announce.devOrigin ? `${announce.devOrigin}/embed` : EMBED_URL);
  const embedOrigin = $derived(announce.devOrigin ?? EMBED_ORIGIN);

  function play() {
    onstart();
    failed = false;
    index = 0;
  }

  function next() {
    if (index + 1 < block.sources.length) index += 1;
    else {
      index = -1;
      failed = true;
    }
  }

  // YouTube: listen to the wrapper, and give up on silence.
  $effect(() => {
    if (source?.type !== 'youtube') return;
    let heard = false;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== embedOrigin) return;
      const data = e.data as { source?: string; state?: string } | null;
      if (data?.source !== 'frameplayer-embed') return;
      if (data.state === 'error') next();
      else heard = true;
    };
    window.addEventListener('message', onMessage);
    const timer = setTimeout(() => {
      if (!heard) next();
    }, WAIT_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
    };
  });

  // A file: its subtitles, as blobs.
  $effect(() => {
    const s = source;
    tracks = [];
    if (s?.type !== 'file') return;
    let live = true;
    const langs = Object.keys(s.subtitles) as Lang[];
    void Promise.all(langs.map(async (l) => ({ lang: l, url: await mediaUrl(s.subtitles[l]!, null, 'text/vtt') }))).then((list) => {
      if (live) tracks = list.filter((x): x is { lang: Lang; url: string } => !!x.url);
    });
    return () => {
      live = false;
    };
  });
</script>

<div class="med">
  {#if source?.type === 'youtube'}
    {#key index}
      <iframe
        src="{embedBase}?v={source.id}&hl={lang}"
        {title}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowfullscreen
        referrerpolicy="strict-origin"
      ></iframe>
    {/key}
  {:else if source?.type === 'file'}
    {#key index}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video src={source.src} controls autoplay playsinline preload="metadata" onerror={next}>
        {#each tracks as tr (tr.lang)}
          <track kind="subtitles" srclang={tr.lang} label={LANG_NAMES[tr.lang]} src={tr.url} default={tr.lang === lang} />
        {/each}
      </video>
    {/key}
  {:else}
    <Thumb src={block.poster} sha256={block.posterSha256} alt={title} class="poster" />
    <button class="pl" aria-label={t('ann.play')} data-tip={t('ann.play')} onclick={play}>
      <svg viewBox="0 0 12 14" aria-hidden="true"><path fill="currentColor" d="M0 0l12 7-12 7z" /></svg>
    </button>
    {#if failed}
      <span class="src">{t('ann.video_failed')}</span>
    {:else if block.sources[0]?.type === 'youtube'}
      <span class="src">{t('ann.youtube_hint')}</span>
    {/if}
  {/if}
</div>

<style>
  .med {
    position: relative;
    aspect-ratio: 16 / 9;
    max-height: 300px;
    width: 100%;
    background: #000;
    overflow: hidden;
  }

  .med :global(.poster),
  iframe,
  video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: 0;
  }

  video {
    background: #000;
  }

  .pl {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 62px;
    height: 62px;
    transform: translate(-50%, -50%);
    border-radius: 50%;
    border: 0;
    background: rgba(12, 10, 12, 0.74);
    color: #fff;
    display: grid;
    place-items: center;
    padding: 0;
    cursor: pointer;
  }

  .pl:hover {
    background: #dd5426;
  }

  .pl svg {
    width: 21px;
    height: 21px;
    margin-left: 3px;
  }

  .src {
    position: absolute;
    left: 12px;
    bottom: 11px;
    max-width: calc(100% - 24px);
    font-size: 12px;
    background: rgba(0, 0, 0, 0.66);
    border-radius: 6px;
    padding: 3px 9px;
    color: #eee;
  }
</style>
