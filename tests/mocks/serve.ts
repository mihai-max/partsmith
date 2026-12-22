import { randomBytes } from 'node:crypto';
import { mockModels } from './models.ts';
import { mockRegistry } from './registry.ts';
await mockModels(Number(process.env.PORT));
if (process.env.REGISTRY_PORT) {
  // Something to download for about two seconds, so that a test can see the progress and press Cancel.
  const filler = randomBytes(200_000);
  await mockRegistry(Number(process.env.REGISTRY_PORT), { pause: Number(process.env.REGISTRY_PAUSE ?? 10), entries: (all) => [...all, { name: 'package/filler', data: filler }] });
}
