/** The one place to rename the product. The server and the build scripts read it too. */
export const APP_NAME = 'Partsmith';
export const APP_SLUG = 'partsmith';
export const APP_VERSION = '0.3.0';
export const PROJECT_EXT = '.partsmith';

/** Limits for code and files that must be treated as hostile. */
export const LIMITS = {
  evaluateMs: 30_000,
  importMs: 90_000,
  analysisMs: 240_000,
  wasmHeapBytes: 1_500 * 1024 * 1024,
  userAllocBytes: 768 * 1024 * 1024,
  /** Plain objects, arrays and strings, estimated. The browser ends the tab at about 4 GB. */
  userHeapBytes: 1_024 * 1024 * 1024,
  recycleHeapBytes: 700 * 1024 * 1024,
  codeChars: 200_000,
  parts: 200,
  triangles: 3_000_000,
  importBytes: 120 * 1024 * 1024,
  unzippedBytes: 400 * 1024 * 1024,
  repairAttempts: 4,
} as const;
