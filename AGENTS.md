## Contributing flow

branch → PR → CI green (`.github/workflows/ci.yml`) → merge; no direct pushes to main.

On Node 22, CI runs on pull requests, pushes to `main`, and manual dispatch:
`npm ci`, `npm run lint`, `npm run build`, `npm run test`, and `npm run test:smoke`
against the bundled demo in local Cloudflare Pages.
