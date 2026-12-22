// Runs inside the sandboxed iframe. It has an opaque origin and no network access.
// It compiles WASM once, starts one worker, and can replace that worker at any time.
(() => {
  let worker = null;
  let entry = '';
  const wasm = {};
  let sources = {};
  const blobUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  const tell = (m) => parent.postMessage(m, '*');

  addEventListener('message', async (e) => {
    if (e.source !== parent || !e.data) return;
    const m = e.data;
    try {
      if (m.type === 'load') {
        entry = blobUrl(m.entry);
        sources = m.sources;
        for (const [k, bytes] of Object.entries(m.wasm)) wasm[k] = await WebAssembly.compile(bytes);
        tell({ type: 'loaded' });
      } else if (m.type === 'spawn') {
        if (worker) worker.terminate();
        worker = new Worker(entry);
        const id = m.id;
        worker.onerror = (err) => tell({ type: 'crash', id, message: String((err && err.message) || 'The worker stopped.').slice(0, 500) });
        worker.postMessage({ port: e.ports[0], wasm, sources }, [e.ports[0]]);
        tell({ type: 'spawned', id });
      } else if (m.type === 'stop' && worker) {
        worker.terminate();
        worker = null;
      }
    } catch (err) {
      tell({ type: 'failed', message: String((err && err.message) || err).slice(0, 500) });
    }
  });
  tell({ type: 'ready' });
})();
