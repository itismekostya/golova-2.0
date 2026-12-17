self.onmessage = async ({ data: { url, stripBytes } }) => {
  const strips = [];
  let source;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Image request failed: " + response.status);
    source = await createImageBitmap(await response.blob(), {
      premultiplyAlpha: "none",
      colorSpaceConversion: "none"
    });
    const { width, height } = source;
    const rows = Math.max(1, Math.floor(stripBytes / (width * 4)));
    const canvas = new OffscreenCanvas(width, Math.min(rows, height));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Image decoding canvas unavailable");

    for (let top = 0; top < height; top += rows) {
      const stripHeight = Math.min(rows, height - top);
      // A raw WebGL upload starts at the bottom of the texture. Write each
      // strip in that order explicitly instead of asking ImageBitmap to flip it.
      context.setTransform(1, 0, 0, -1, 0, stripHeight);
      context.globalCompositeOperation = "copy";
      context.drawImage(source, 0, top, width, stripHeight, 0, 0, width, stripHeight);
      const pixels = context.getImageData(0, 0, width, stripHeight).data;
      strips.push({ pixels: pixels.buffer, height: stripHeight, y: height - top - stripHeight });
    }
    self.postMessage({ width, height, strips }, strips.map(({ pixels }) => pixels));
  } catch (error) {
    self.postMessage({ error: error.message });
  } finally {
    source?.close();
  }
};
