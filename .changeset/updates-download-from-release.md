---
"frameplayer": patch
---

Updates download where they used to stall

On some networks the update button appeared but the download never finished,
because long transfers from the server the update was fetched from were cut
off. Updates now download from a different place, which also reaches copies of
the player that are already installed.
