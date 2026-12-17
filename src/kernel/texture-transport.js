// A page becomes visible only after all of its pixels are resident in the GPU.
const STRIP_BYTES = 2 * 1024 * 1024;

export function createTextureTransport(three, renderer, configure) {
  let worker;
  let closed = false;
  let active;
  const jobs = [];

  function finish(job, error) {
    if (job.frame != null) cancelAnimationFrame(job.frame);
    if (error) {
      job.texture?.dispose();
      job.reject(error);
    } else {
      job.resolve(job.texture);
    }
    active = null;
    pump();
  }

  function upload(job) {
    job.frame = null;
    try {
      if (!job.valid()) throw new Error("Obsolete image request");
      if (!job.texture) {
        job.texture = configure(new three.DataTexture(null, job.width, job.height));
        job.texture.source.dataReady = false;
        job.texture.flipY = false;
        renderer.initTexture(job.texture);
      }
      const { pixels, height, y } = job.strips.shift();
      const strip = new three.DataTexture(new Uint8Array(pixels), job.width, height);
      renderer.copyTextureToTexture(strip, job.texture, null, new three.Vector2(0, y));
      if (job.strips.length) job.frame = requestAnimationFrame(() => upload(job));
      else finish(job);
    } catch (error) {
      finish(job, error);
    }
  }

  function pump() {
    if (closed || active || !jobs.length) return;
    const job = jobs.shift();
    active = job;
    try {
      if (!job.valid()) throw new Error("Obsolete image request");
      if (!worker) {
        worker = new Worker(new URL("./texture-worker.js?v=20261125-color-profile", import.meta.url), { type: "module" });
        worker.onmessage = ({ data }) => {
          const job = active;
          if (!job) return;
          if (data.error) {
            finish(job, new Error(data.error));
            return;
          }
          Object.assign(job, data);
          if (Math.max(job.width, job.height) > renderer.capabilities.maxTextureSize) {
            finish(job, new Error("Image exceeds the GPU texture size"));
            return;
          }
          job.frame = requestAnimationFrame(() => upload(job));
        };
        worker.onerror = ({ message }) => {
          worker.terminate();
          worker = null;
          if (active) finish(active, new Error(message || "Texture worker failed"));
        };
      }
      worker.postMessage({ url: job.url, stripBytes: STRIP_BYTES });
    } catch (error) {
      finish(job, error);
    }
  }

  return {
    load(src, valid) {
      if (closed) return Promise.reject(new Error("Texture transport closed"));
      return new Promise((resolve, reject) => {
        jobs.push({ url: new URL(src, document.baseURI).href, valid, resolve, reject });
        pump();
      });
    },
    dispose() {
      closed = true;
      worker?.terminate();
      if (active) finish(active, new Error("Texture transport closed"));
      for (const job of jobs.splice(0)) job.reject(new Error("Texture transport closed"));
    }
  };
}
