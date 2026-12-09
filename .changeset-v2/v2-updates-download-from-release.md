---
"frameplayer": patch
---

Updates download where they used to stall

On some networks the update button appeared but the download never finished, because long transfers from the server updates came from were cut off. The player now downloads updates from a second place first, and falls back to the first.
