export { detectFormat, fileExtensionForFormat, formatFromPath } from "./formatDetect.js";

/**
 * Formats offered for Shape and Playground transforms. fimod's `raw` is left out:
 * it is output-only and bypasses the transform, so it fails with `-e` and `-m`.
 */
export const FORMATS = ["json", "json-compact", "ndjson", "yaml", "toml", "csv", "txt", "lines"];
