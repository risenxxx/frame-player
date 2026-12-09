---
"frameplayer": patch
---

Downloading an update no longer hangs, and picks up where it stopped

When the connection dropped or went silent during an update's download, the button could stay at "Downloading" for good, and a new try started again from zero. The download now gives up on a silent connection after half a minute and tries again by itself several times, continuing from the part it already has, even after the player was closed in between. The percent now moves smoothly and never goes backwards, and once everything is downloaded the button says "Preparing update…" while the update is unpacked and checked, instead of sitting at 70 % for a while. A copy more than one version behind downloads the whole update at once, instead of first trying a small download that could not work for it.
