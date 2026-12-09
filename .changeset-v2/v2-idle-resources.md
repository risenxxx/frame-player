---
"frameplayer": patch
---

Less processor and disk use when the player is doing nothing

After a network stream or a torrent had shown its loading spinner, the window kept redrawing on every frame until the player was closed, which cost a quarter to half of a processor core with the film paused or already closed. It now goes quiet once the spinner is gone, and so do the other waiting animations (the corner chips, the cast and watching-together panels, the catalog's placeholders). Finding an episode's intro no longer reads the first ten minutes of the file and its neighbour again on every open, which for a 4K film was several gigabytes: what it learns is kept and reused. On Windows that search and the seekbar previews now read the disk at background priority, so they stay out of playback's way, and the seekbar previews are saved less often while they are being made.
