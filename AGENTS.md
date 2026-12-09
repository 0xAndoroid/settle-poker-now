## Contributing flow

local branch → independent review of its one squashed commit → `wt merge --no-commit --no-remove -y`, which runs the `pre-merge` checks in `.config/wt.toml` and then pushes main → CI on main (`.github/workflows/ci.yml`); no pull requests, and work branches are not pushed.

On Node 22, CI runs on pushes to `main` and manual dispatch:
`npm ci`, `npm run lint`, `npm run build`, `npm run test`, and `npm run test:smoke`
against the bundled demo in local Cloudflare Pages.
