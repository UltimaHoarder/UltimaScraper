/* Runs Bergamot, Firefox's offline translation engine, for browsers without a
 * built-in translator. Modelled on Firefox's translations-engine.worker.js.
 *
 * The engine (bergamot-translator.js and its wasm) and the language models
 * come from the WebUI server, which mirrors them from Mozilla. Nothing leaves
 * this browser: the text is translated here and kept only in memory.
 *
 * Messages in:  { id, text, steps: [{ key, source, target, files: { [fileType]: { url, name, alignment } } }], engineUrl }
 * Messages out: { id, text } or { id, error }
 */

/* global loadBergamot */
importScripts('./bergamot-translator.js');

let enginePromise = null;
let service = null;
/** key → Promise<TranslationModel> */
const models = new Map();

async function fetchBuffer(url) {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.arrayBuffer();
}

function engine(engineUrl) {
  if (!enginePromise) {
    enginePromise = fetchBuffer(engineUrl).then(
      (wasmBinary) =>
        new Promise((resolve, reject) => {
          const bergamot = loadBergamot({
            // Firefox starts at 40 MiB and lets the heap grow.
            INITIAL_MEMORY: 41_943_040,
            print: () => {},
            onAbort() {
              reject(new Error('The translation engine failed to start.'));
            },
            onRuntimeInitialized: async () => {
              await Promise.resolve();
              service = new bergamot.BlockingService({ cacheSize: 0 });
              resolve(bergamot);
            },
            wasmBinary,
          });
        }),
    );
    enginePromise.catch(() => {
      enginePromise = null;
    });
  }
  return enginePromise;
}

function textConfig(config) {
  const indent = '            ';
  let result = '\n';
  for (const [key, value] of Object.entries(config)) result += `${indent}${key}: ${value}\n`;
  return result + indent;
}

async function buildModel(bergamot, step) {
  const entries = await Promise.all(
    Object.entries(step.files).map(async ([fileType, file]) => [fileType, file, await fetchBuffer(file.url)]),
  );
  const memory = {};
  for (const [fileType, file, buffer] of entries) {
    const aligned = new bergamot.AlignedMemory(buffer.byteLength, file.alignment);
    aligned.getByteArrayView().set(new Uint8Array(buffer));
    memory[fileType] = aligned;
  }
  const vocabList = new bergamot.AlignedMemoryList();
  if (memory.vocab) {
    vocabList.push_back(memory.vocab);
  } else if (memory.srcvocab && memory.trgvocab) {
    vocabList.push_back(memory.srcvocab);
    vocabList.push_back(memory.trgvocab);
  } else {
    throw new Error('The language model has no vocabulary.');
  }
  const config = textConfig({
    'beam-size': '1',
    normalize: '1.0',
    'word-penalty': '0',
    'max-length-break': '128',
    'mini-batch-words': '1024',
    workspace: '128',
    'max-length-factor': '2.0',
    'skip-cost': 'true',
    'cpu-threads': '0',
    quiet: 'true',
    'quiet-translation': 'true',
    'gemm-precision': step.files.model.name.endsWith('intgemm8.bin') ? 'int8shiftAll' : 'int8shiftAlphaAll',
    alignment: 'soft',
  });
  return new bergamot.TranslationModel(
    step.source,
    step.target,
    config,
    memory.model,
    memory.lex ?? null,
    vocabList,
    null,
  );
}

function model(bergamot, step) {
  let promise = models.get(step.key);
  if (!promise) {
    promise = buildModel(bergamot, step);
    models.set(step.key, promise);
    promise.catch(() => models.delete(step.key));
  }
  return promise;
}

// One translation at a time: the blocking service is not reentrant.
let queue = Promise.resolve();

async function translate({ text, steps, engineUrl }) {
  const bergamot = await engine(engineUrl);
  const loaded = await Promise.all(steps.map((step) => model(bergamot, step)));
  const messages = new bergamot.VectorString();
  const options = new bergamot.VectorResponseOptions();
  let responses = null;
  try {
    messages.push_back(text);
    options.push_back({ qualityScores: false, alignment: true, html: false });
    responses =
      loaded.length === 1
        ? service.translate(loaded[0], messages, options)
        : service.translateViaPivoting(loaded[0], loaded[1], messages, options);
    return responses.get(0).getTranslatedText();
  } finally {
    messages.delete();
    options.delete();
    responses?.delete();
  }
}

self.onmessage = (event) => {
  const request = event.data;
  queue = queue
    .then(() => translate(request))
    .then(
      (text) => self.postMessage({ id: request.id, text }),
      (error) => self.postMessage({ id: request.id, error: String(error?.message ?? error) }),
    );
};
