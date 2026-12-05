<script lang="ts">
  /// What an audio file shows instead of a picture: its cover over a blurred
  /// copy of itself, the title, the artist and the album, and the line of the
  /// lyrics being sung. See `audio-screen.svelte.ts` for when it is up and
  /// where each of those comes from.
  ///
  /// Takes no pointer events at all: a click on it is a click on the video —
  /// pause, a double click for fullscreen, the wheel for the volume — which
  /// `onVideoClick` only answers when the click lands on the player itself.
  import Blurred from '$lib/components/Blurred.svelte';
  import { audioScreen } from '$lib/audio-screen.svelte';
  import { player } from '$lib/player.svelte';
  import Parts from './Parts.svelte';

  const byline = $derived(audioScreen.tags.artist);
  // The same separator the track menus put between a track's name and its
  // language: two facts about one thing, not a list.
  const album = $derived([audioScreen.tags.album, audioScreen.tags.year]);
  const hasAlbum = $derived(album.some(Boolean));
</script>

<div class="audio-screen" aria-hidden="true">
  {#if audioScreen.cover}
    <div class="audio-wash"><Blurred src={audioScreen.cover} /></div>
  {/if}
  <div class="audio-body">
    <div class="audio-cover" class:empty={!audioScreen.cover}>
      {#if audioScreen.cover}
        <img src={audioScreen.cover} alt="" draggable="false" />
      {:else}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
        </svg>
      {/if}
    </div>
    <div class="audio-text">
      <div class="audio-title">{player.displayTitle}</div>
      {#if byline}<div class="audio-artist">{byline}</div>{/if}
      {#if hasAlbum}<div class="audio-album"><Parts line={album} /></div>{/if}
      {#key audioScreen.lyric}
        {#if audioScreen.lyric}<div class="audio-lyric">{audioScreen.lyric}</div>{/if}
      {/key}
    </div>
  </div>
</div>

<style>
  /* Opaque: with no picture mpv paints only its black field, and the blurred
     wash is the whole of the background — and where there is no cover, the
     player's own dark (gotcha 10 holds either way). */
  .audio-screen {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: var(--base);
    pointer-events: none;
    /* The screen's own box, asked by the `@container` rules below. Since the Skathi pin `9d8757e3` a container
       query no longer costs every screen a whole restyle at each step of a live resize (it did on `06671c4e`,
       KNOWN-ISSUES 89): measured the same or faster, and the same pictures, against the window-size version. */
    container-type: size;
  }

  /* Dark enough that the quietest text reads over a white cover. */
  .audio-wash {
    position: absolute;
    inset: 0;
    opacity: 0.3;
  }

  /* The space between the title bar and the control bar, so neither ever
     covers the cover. */
  .audio-body {
    position: absolute;
    inset: calc(var(--top-reach, 48px) + 8px) 40px calc(var(--bar-reach, 98px) + 12px);
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
    gap: 48px;
    color: var(--fg);
  }

  .audio-cover {
    flex: none;
    width: min(56cqh, 36cqw, 400px);
    aspect-ratio: 1;
    border-radius: var(--r2);
    overflow: hidden;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
  }

  .audio-cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .audio-cover.empty {
    display: grid;
    place-items: center;
    background: linear-gradient(145deg, #2a2a36, #18181f);
    color: var(--fg3);
  }

  .audio-cover.empty svg {
    width: 38%;
    height: 38%;
  }

  .audio-text {
    flex: 0 1 auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 460px;
    min-width: 0;
  }

  .audio-artist,
  .audio-album {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .audio-title {
    margin-bottom: 4px;
    font-size: 36px;
    line-height: 1.12;
    font-weight: 600;
    letter-spacing: var(--tight2);
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }

  .audio-artist {
    font-size: 15px;
    color: #dcdce4;
  }

  .audio-album {
    font-size: 14px;
    color: #d2d2da;
  }

  .audio-lyric {
    margin-top: 22px;
    font-size: 20px;
    line-height: 1.4;
    text-shadow: 0 1px 8px rgba(0, 0, 0, 0.6);
    white-space: pre-line;
    animation: audio-lyric-in 0.25s ease-out;
  }

  @keyframes audio-lyric-in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }

  @container (max-width: 1100px) {
    .audio-body {
      gap: 30px;
    }

    .audio-title {
      font-size: 27px;
    }
  }

  /* A tall window: the cover over the text. */
  @container (max-aspect-ratio: 1 / 1) {
    .audio-body {
      flex-direction: column;
      gap: 22px;
      inset: calc(var(--top-reach, 48px) + 8px) 24px calc(var(--bar-reach, 98px) + 12px);
      text-align: center;
    }

    .audio-cover {
      width: min(50cqh, 64cqw, 400px);
    }

    .audio-text {
      align-items: center;
      max-width: 100%;
    }
  }

  /* A short window — the mini player, or one dragged low and wide. */
  @container (max-height: 380px) {
    .audio-body {
      gap: 20px;
      inset: calc(var(--top-reach, 40px) + 4px) 24px calc(var(--bar-reach, 72px) + 6px);
    }

    .audio-cover {
      width: min(100cqh - 176px, 36cqw);
    }

    .audio-title {
      font-size: 19px;
      -webkit-line-clamp: 2;
      line-clamp: 2;
    }

    .audio-lyric {
      margin-top: 8px;
      font-size: 15px;
    }
  }

  @container (max-height: 260px) {
    .audio-album,
    .audio-lyric {
      display: none;
    }

    .audio-title {
      font-size: 16px;
      -webkit-line-clamp: 1;
      line-clamp: 1;
    }

    .audio-artist {
      font-size: 13px;
    }
  }
</style>
