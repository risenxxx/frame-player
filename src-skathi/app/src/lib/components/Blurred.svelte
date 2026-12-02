<script lang="ts">
  /// A picture far out of focus, filling the box it is put in.
  ///
  /// Baked, not filtered: it is drawn 48 pixels wide, blurred there once and left
  /// as a picture that size. A `filter: blur()` this wide would be drawn again
  /// with every frame, and Skathi does not draw the darkening half of one at all.
  const W = 48;
  const H = 27;
  const RADIUS = 4;

  let { src }: { src: string } = $props();
  let canvas = $state<HTMLCanvasElement | undefined>();

  /// One pass of a box blur along one axis, edges held.
  function pass(from: Uint8ClampedArray, to: Uint8ClampedArray, stepX: number, stepY: number) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          for (let d = -RADIUS; d <= RADIUS; d++) {
            const px = Math.min(W - 1, Math.max(0, x + d * stepX));
            const py = Math.min(H - 1, Math.max(0, y + d * stepY));
            sum += from[(py * W + px) * 4 + c];
          }
          to[(y * W + x) * 4 + c] = sum / (RADIUS * 2 + 1);
        }
        to[(y * W + x) * 4 + 3] = 255;
      }
    }
  }

  $effect(() => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    const img = new Image();
    let live = true;
    img.onload = () => {
      if (!live) return;
      ctx.drawImage(img, 0, 0, W, H);
      const picture = ctx.getImageData(0, 0, W, H);
      let a = picture.data;
      let b = new Uint8ClampedArray(a.length);
      for (let i = 0; i < 2; i++) {
        pass(a, b, 1, 0);
        pass(b, a, 0, 1);
      }
      ctx.putImageData(picture, 0, 0);
    };
    img.src = src;
    return () => {
      live = false;
    };
  });
</script>

<canvas bind:this={canvas} width={W} height={H} aria-hidden="true"></canvas>

<style>
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
</style>
