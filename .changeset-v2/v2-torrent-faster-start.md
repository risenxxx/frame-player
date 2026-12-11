---
"frameplayer": patch
---

Torrents start and resume after a seek sooner

A torrent no longer waits on a single peer for the part of the film you are about to watch. When that part is being fetched by one peer, other peers now fetch it alongside, so playback starts, and picks up after a jump, at the speed of the swarm rather than of one peer. After a jump into the middle, the rest of the swarm now downloads what comes after that point instead of going back to the part you skipped, so playback keeps up better once it has resumed.
