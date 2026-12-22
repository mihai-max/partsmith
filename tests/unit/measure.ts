import { appendFileSync, mkdirSync } from 'node:fs';
/** Writes measured errors to test-results/measurements.txt, so that they can be read and quoted. */
export function measured(line: string): void {
  mkdirSync('test-results', { recursive: true });
  appendFileSync('test-results/measurements.txt', `${line}\n`);
}
