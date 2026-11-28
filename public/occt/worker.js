/* global importScripts, occtimportjs */
importScripts('/occt/occt-import-js.js');

let occtPromise = null;

function getOcct() {
  if (!occtPromise) {
    occtPromise = occtimportjs({
      locateFile: (path) => `/occt/${path}`,
    });
  }
  return occtPromise;
}

self.onmessage = async (ev) => {
  const { id, format, buffer, params } = ev.data;
  try {
    const occt = await getOcct();
    const bytes = new Uint8Array(buffer);
    let result;
    if (format === 'step') {
      result = occt.ReadStepFile(bytes, params ?? null);
    } else if (format === 'iges') {
      result = occt.ReadIgesFile(bytes, params ?? null);
    } else if (format === 'brep') {
      result = occt.ReadBrepFile(bytes, params ?? null);
    } else {
      throw new Error(`Unsupported CAD format: ${format}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
