# Contributing

Bug reports, fixes, examples and translations are welcome. For a larger change, open an issue first.
Report security problems as described in [docs/SECURITY.md](docs/SECURITY.md), not in a public issue.

## Set up

You need Node 22.18 or newer. CI uses Node 24.

```sh
npm ci
npm run dev        # server and Vite with reload
```

## Before a pull request

```sh
npm run check      # types
npm test           # unit tests
npm run build
npx playwright install chromium   # once
npm run test:e2e   # real build, real server, Chromium
```

The end-to-end tests use `dist/` and `dist-server/`, so build first.

## Rules

- Model code is hostile. It runs only in the sandbox, never in the page or on the server.
- Everything that leaves the sandbox passes through `src/shared/validate.ts`. Extend the checks when you add a field.
- Do not loosen a policy in `server/static.ts` or `scripts/build-sandbox.mjs` without a test in `tests/e2e/sandbox.spec.ts`.
- A calculation needs a test against theory or a hand-calculated value.
- Texts in the interface go into every file in `src/i18n/`. Use short, plain sentences.
- Record decisions that others will ask about in `docs/DECISIONS.md`.
- New dependencies need a licence that fits Apache-2.0. `npm run build` updates `THIRD_PARTY_LICENSES`.

By contributing you agree that your work is published under the Apache License 2.0.
