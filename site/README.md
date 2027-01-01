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

Start the **website** workflow on GitHub by hand, from `main`. In the repository's settings, Pages must have "GitHub Actions" as its source. The published site is public, also when the repository is private.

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
| The demo assistant's prepared answers | `demo/assistant.js` |

After a visible change, renew the pictures with `node test/capture.mjs` and build again.

## Use a real 3D scan

The house on the front page and in the demo is one GLB file, described by `house/house.json`.

1. Put the scan in `house/`, for example `house/scan.glb`, in metres with Y up. Anyone can download it, so remove what should not be public.
2. In `house/house.json`, set `model` to its file name and `modelName` to the name the demo shows. Line it up with `placement` (`x` and `z` in metres, `rotation` in degrees).
3. Change `rooms` to match the scan. The `deviceKey` of an object is the device from `demo/home.js` that it controls, and lamps get their light on the front page from it.

`npm run house` draws the stand-in, `house/house.glb`, again from `house.json`.

## When the web app changes

`.github/instructions/site.instructions.md` tells Copilot's review what the demo does differently on purpose. Update it when that changes.

An API call that the demo does not know answers "not part of the demo" and is written to the browser console. Add it to `demo/kernel.js`.
