/**
 * Extracts the self-contained PineTS worker source that `@luxalgo/vela-pinets`
 * embeds as a string literal for its default Blob-URL worker.
 *
 * The add-on serves that source as a same-origin static file and passes its URL
 * via `new PineWorkerEngine({ workerUrl })`, so the preview CSP can stay on
 * `worker-src 'self'` without `blob:`.
 */
export function extractEmbeddedWorker(code) {
  const marker = '"use strict";(()=>{';
  const markerIndex = code.indexOf(marker);
  if (markerIndex < 0) {
    return null;
  }
  const quoteIndex = markerIndex - 1;
  const quote = code[quoteIndex];
  if (quote !== "'" && quote !== '"') {
    return null;
  }
  let closeIndex = -1;
  let escaped = false;
  for (let index = markerIndex; index < code.length; index += 1) {
    const character = code[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === quote) {
      closeIndex = index;
      break;
    }
  }
  if (closeIndex < 0) {
    return null;
  }
  const literal = code.slice(quoteIndex, closeIndex + 1);
  const source = new Function(`"use strict"; return (${literal});`)();
  if (
    typeof source !== "string" ||
    source.length < 500_000 ||
    !source.includes('"prepare"') ||
    !source.includes('"execute"') ||
    !source.includes("postMessage")
  ) {
    throw new Error("Extracted @luxalgo/vela-pinets worker failed sanity checks");
  }
  return {
    start: quoteIndex,
    end: closeIndex + 1,
    source,
  };
}
