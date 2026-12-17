# Deep Sea Derby (demo)

A LakeBums Interactive demo of a fleetwide 50/50 fishing game for cruise ship casinos.
Guests play on their phones; a lounge screen shows the shared ocean, the pot, a photo wall and the weigh-in.

## Links once deployed

- Phones: `https://<your-service>.onrender.com/`
- Lounge screen (TV): `https://<your-service>.onrender.com/#lounge`

## Settings (Render environment variables)

- `ACCESS_CODE`: code guests type to join. Leave empty for an open demo.
- `HOST_CODE`: code that unlocks the presenter controls (the gear button on the lounge screen).

## How it works

- `src/server.mjs` runs the derby: clock, pot, simulated fleet, the random draw, and keeps sent photos in memory (they clear when the server restarts).
- `public/index.html` is the whole game page (phone and lounge views).
- `node scripts/build.mjs` bundles the server into `dist/server.js`, which is committed so Render needs no install.

Demo only: play money, no real payments, and the draw is a plain random pick standing in for a certified RNG.
