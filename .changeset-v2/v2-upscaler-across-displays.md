---
"frameplayer": patch
---

On Windows the upscaler no longer prepares again when the window moves to another display

With the upscaler on, moving the window between an HDR display and an SDR one, or resizing it, made the player prepare the upscaler again: the picture stood still for about ten seconds each time, even on a display it had already been prepared for. It is now prepared once and kept, whichever display the window is on and whatever its size. After this update it is prepared once more, the first time it runs.
