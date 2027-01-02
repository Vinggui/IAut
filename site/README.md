# IAut website and demo

The front page, and a demo that runs the real web app (`../web`) with a made-up home behind it. Everything is static: in the demo, `demo/kernel.js` answers the app's requests inside the visitor's browser, and nothing is saved.

```sh
(cd ../web && npm ci --force)
npm ci
npm run build     # site/dist; add "-- --keep-app" to reuse the last build of the web app
npm run serve     # http://127.0.0.1:4400/IAut/
npm test          # needs Playwright's Chromium: npx playwright install chromium
```

## Publish

Every IAut release publishes the website and the demo, built from the released commit. To publish in between, start the **website** workflow on GitHub by hand, from `main`. In the repository's settings, Pages must have "GitHub Actions" as its source.

A repository has one Pages site. The hosted web app (`pages.yml`, off unless the variable `PAGES_ENABLED` is `true`) uses the same one, so the website workflow does nothing while that is on. To have both, host the web app on Cloudflare Pages, as the main README describes.

## Change the content

| What | Where |
| --- | --- |
| Driver registry and ready drivers | `content/registry.json` (`group`: bundled, official, experimental or community; `public`: whether the page links to the repository) |
| Features | `content/features.json` |
| Architecture page | `src/architecture.html`, its examples in `content/flows.json`, and the two example drivers in `content/examples/` |
| Tour of the app | `content/screens.json` |
| Links to this repository and the install steps | `repositoryPublic` in `content/site.json` |
| Donation section | `donations` in `content/site.json`; it is left out of the page until `enabled` is true |
| The demo's devices, people, automations and history | `demo/home.js` |
| What the web app switches off in the demo: signing out, the login page, adding and deleting users | `isDemo` in `../web/src/app/core/demo.ts` |
| The demo assistant's prepared answers | `demo/assistant.js` |

After a visible change, renew the pictures with `node test/capture.mjs` and build again.

## Use a real 3D scan

The house on the front page and in the demo is one GLB file, described by `house/house.json`.

1. Put the scan in `house/`, for example `house/scan.glb`, in metres with Y up. Anyone can download it, so remove what should not be public.
2. In `house/house.json`, set `model` to its file name and `modelName` to the name the demo shows. Line it up with `placement` (`x` and `z` in metres, `rotation` in degrees).
3. Change `rooms` to match the scan. The `deviceKey` of an object is the device from `demo/home.js` that it controls, and lamps get their light on the front page from it. `x` and `z` are where the middle of the whole scan goes, yard included, so the scan and the rooms line up in the demo and on the front page. An object with the drawing `door-opening` is an opening in the wall it stands on, and the room `garden` is the yard, which the front page draws from `plinths` and `sprinklers` instead. The TV, fridge, fan, air conditioner, front door and garage door on the front page are found by their `id`. The moving ones only move if the GLB has separate nodes with that name (the garage door has five: `garage-door-0` to `garage-door-4`, from the bottom). `plinths` are the blocks below the house on the front page; remove them if the scan has its own ground. Put `sprinklers` where the lawn is.

`npm run house` draws the stand-in, `house/house.glb`, again from `house.json`.

## When the web app changes

`.github/instructions/site.instructions.md` tells Copilot's review what the demo does differently on purpose. Update it when that changes.

The demo is built from the same code, so changes to its screens need no work. GitHub runs these checks on every push that touches `web/`, `internal/api/` or `site/`, and a red **website** check means the demo needs attention. It does not hold back a release.

- **A request that the demo does not answer:** `npm run coverage` lists them. Add an answer to `demo/kernel.js`, or name the request in `demo/not-in-demo.json` with the reason.
- **A different behavior of the server**, such as the order in which a rule runs: no check finds this. Change `demo/kernel.js` by hand.
