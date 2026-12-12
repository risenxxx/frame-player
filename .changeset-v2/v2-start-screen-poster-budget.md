---
"frameplayer": patch
---

The start screen no longer spends a long time on a video it cannot read

A video still downloading in "Continue watching" could keep a processor core busy for about twenty seconds every time the player started, while the player looked for a picture for its card, and the cards after it waited. Reading a picture for a card now stops after a moment, a video that gives none shows the usual placeholder and is not tried again until the file changes, and a picture found once is kept, so the next start shows it straight away.
