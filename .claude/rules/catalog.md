---
paths:
  - "src-tauri/src/catalog.rs"
  - "src/lib/catalog.svelte.ts"
  - "src/lib/components/CatalogDialog.svelte"
  - "services/tmdb/**"
  - "src-skathi/src/catalog*.rs"
  - "src-skathi/app/src/lib/catalog.svelte.ts"
  - "src-skathi/app/src/host/catalog.ts"
---

# catalog — the short form

The short form of [`docs/rules/catalog.md`](../../docs/rules/catalog.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** Version 2's host has its own copy of `catalog.rs`, without Tauri (`src-skathi/src/catalog.rs`), behind `native:catalog` (`src-skathi/src/catalog_module.rs`: every call is started and answered by its `done` event on the host's network runtime, as `native:torrents` is), and its page carries a copy of the page side that reaches it through `src-skathi/app/src/host/catalog.ts`. Every rule here holds for both, and a fix to one of those files is made in both generations. What differs in version 2: a release's `.torrent` is cached in version 2's own torrent state folder (`torrent::cache_metadata` there), and a call that panics is answered as an error rather than never.

## Modules

| Path | What lives there |
|---|---|
| `src-tauri/src/catalog.rs` + `src/lib/catalog.svelte.ts` + `CatalogDialog.svelte` | Finding something to watch: TMDB for *what* (posters, localised titles, seasons) and a Torznab-compatible indexer for *where from* (trackers, quality, dubs, seeders, a magnet). On by default with a switch to turn it off; the metadata proxy and the indexer are both settings. See "The catalog" below |

## Rules

- **The catalog is two services and one rule about which answers what.** A metadata service says *what* to watch — posters, localised titles, descriptions, how many seasons a series has — and a Torznab-compatible indexer says … → [catalog](../../docs/rules/catalog.md)
- **A release's tracks are read on a click, and leave nothing behind.** Version 2's Tracks button asks the VPN question, adds the torrent to the one session, holds it while FFmpeg reads the main file's headers over the loopback server, and forgets it afterwards only by the path of the folder the host says the add created (`TorrentInfo.created`, `None` when any recorded root is gone or unreadable) and only if nothing opened it meanwhile; it joins the swarm, so never for a whole list … → [catalog](../../docs/rules/catalog.md)
