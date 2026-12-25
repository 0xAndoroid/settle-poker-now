# settle.andrew.ee

> Minimum-payment settlement for PokerNow home games, with shareable game
> links. The look is Halo in Telegram's palette, dark and light.

Paste a [PokerNow](https://www.pokernow.club/) game URL → fetch the ledger →
compute the optimized settlement plan → share a link where friends see what
they owe and tick it off.

Live at **[settle.andrew.ee](https://settle.andrew.ee)** (or the deployment
alias [settle-poker-now.pages.dev](https://settle-poker-now.pages.dev)).

## How it works

1. The browser hits a Cloudflare Pages Function at `/api/ledger?gameId=…` —
   the function proxies the PokerNow CSV (PokerNow does not send CORS
   headers, so a direct browser fetch fails).
2. Rows are aggregated by `player_id` (not nickname — players can rename
   mid-session). Net is summed in **integer cents** to avoid float drift.
3. **Isolation rules** are resolved first. Any player marked "settles only
   with X" is paired off via a forced transaction, with their net folded
   into the counterpart's net. Chains collapse transitively (A → B → C
   processes A first, then B carrying A's net into C). Cycles
   (A → B, B → A) are detected and rejected with a clear UI flag.
4. **Optimal subset-sum partitioning** settles the remaining players for
   tables of ≤ 15 — bitmask DP partitions the residual roster into the
   maximum number of disjoint zero-sum subsets, each settling in
   k − 1 internal payments. **Provably minimum, not a heuristic.** The
   greedy max-creditor↔max-debtor fallback kicks in for tables larger
   than 15 (where the 2^N partition would blow up in latency).
5. **Aliases** fold a duplicate `player_id` into another (someone
   reconnected, rebought, or showed up under a fresh nickname). The
   aliased player disappears from the active roster; their net is added
   to the canonical target. Settlement, isolation rules, and adjustments
   all run on the COLLAPSED roster.
6. Already-paid transfers are recorded as **adjustments** that re-balance
   nets before settlement. All local state — game id, adjustments,
   isolations, aliases — is base64url-encoded into the URL hash so
   links are shareable.
7. "Get the shared link" (or "Finish game" at a live table) finalizes the
   plan. It creates a shareable game link that the group can use to view
   payments and mark transfers complete.

If the ledger does not balance, choose how to absorb the discrepancy before
settlement: winnings/losses (the default, before prior payments), cash-outs,
or one selected player. Missing money reduces winners' nets in proportion to
their winnings; surplus money reduces losers' losses in proportion to their
losses. Local choices are shared in the URL hash; live choices sync to every
viewer. Finalization stores the selected method and corrected nets. Older
finalized games retain their stored nets without inferring a balancing method.

## Words on the page

The page uses plain names for what the code calls something else: "Same person
as" is an alias, "Settles only with" is an isolation rule, "Pays with" is a
payment preference (rail), "Already paid" is an adjustment or prior payment,
"Results" is the ledger, and "Get the shared link" or "Finish game" finalizes.

## Confirming payments

Release the client and Functions together. The client sends the preview as
`confirmedPayments`: one `[payerId, recipientId, amountCents, forced]` tuple
per transfer, sorted by those fields in order. IDs use UTF-16 code unit
order, independent of the browser's language. The server computes the plan
from the ledger and checks it before writing. A malformed list returns 400.
If a transfer changed, the server returns 409; refresh and review the plan.
Older callers can omit the field, but then the server cannot check the
result against the preview.

The full-loss shortcut also checks the live table revision, host and amount
in the selected rounding mode. A stale offer requires a new confirmation.
Manually recorded prior payments do not use that shortcut.

A queued final cashout records the buy-in it closes in `finalBuyInId`.
Retries keep that ID, so a competing final followed by a rebuy requires
a new cashout. Older requests without the ID cannot make this check.

## Stack

- **Vite** + **React 19** + **TypeScript** (strict mode)
- **Tailwind CSS** for layout; `src/styles/globals.css` owns every colour, radius,
  curve and duration, and `tailwind.config.js` and `src/lib/motion.ts` read them
- **Cloudflare Pages** for hosting + a Pages Function for the CSV proxy
- **Vitest** — unit tests covering settlement, isolation chains + cycle
  detection, CSV parsing, URL parsing, money helpers, hash state

## Algorithm notes

Minimum-transactions debt simplification is NP-hard in general
(subset-sum reduction). For tables ≤ 15 players we run the **exact
optimum** via a bitmask DP: enumerate all `2^N` subsets, mark every
zero-sum subset, then `f[mask] = max disjoint zero-sum subsets in mask`
via the standard anchor-on-lowest-bit recurrence (`O(3^N)` worst case ≈
14M ops at N=15, well under 100 ms). Min txns = `N − k` where `k` is the
partition count. Above the threshold we fall back to the greedy
max-creditor↔max-debtor heuristic.

Determinism: balances are sorted by `player_id` before bit assignment,
so the same logical pool always maps to the same partition. Ties between
equal-magnitude balances inside greedy break by `player_id`
lexicographic ordering.

Isolation is resolved as a topological reduction on a directed graph
(child → counterpart). Leaves are processed first; each leaf settles
entirely with its parent and folds its net into the parent's, then is
removed. Any nodes that remain after the topological pass are members of
a cycle and surfaced as such — settlement is refused for them with a
clear "break the cycle" message.

## Development

```sh
npm install
npm run dev          # vite dev server on http://localhost:5173
npm run test         # vitest
npm run lint
npm run build        # tsc + vite build into ./dist
npm run worker:dev   # wrangler pages dev — exercises /api/ledger locally
```

## Deployment

Deploys are **manual** — no GitHub-Actions or git-connected auto-deploy.
Apply pending D1 migrations first: the deployed Functions expect the newest
schema.

```sh
npx wrangler d1 migrations apply settle-poker-now-db --remote
npm run deploy
# alias for: npm run build && wrangler pages deploy dist --project-name=settle-poker-now
```

The Pages Function in `functions/api/ledger.ts` ships automatically with
the static assets; no separate worker config is required.

## Function errors

Cloudflare Pages keeps no Function logs. An uncaught exception in any
Function returns a JSON 500 whose `error` text carries an error id, and is
recorded under that id in the `function_errors` table (time, method, path,
error name, message, stack, `cf-ray`). Read the newest rows with:

```sh
npx wrangler d1 execute settle-poker-now-db --remote --command \
  "SELECT id, datetime(occurred_at / 1000, 'unixepoch') AS utc, method, pathname, error_name, message, stack, cf_ray FROM function_errors ORDER BY occurred_at DESC LIMIT 20"
```

The row is written after the response, with three retries over 20 seconds.
If D1 is unreachable for that whole time, the row is lost.

Because the exception is caught, Cloudflare no longer reports it as one: the
Functions metrics count the request as a success, and a live
`wrangler pages deployment tail` shows it with outcome `ok`, status 500 and a
`function error <id>` console line. To count failures, count HTTP 500
responses or rows in `function_errors`.

## Project layout

```
.
├── functions/
│   └── api/
│       └── ledger.ts        # CF Pages Function — proxies PokerNow CSV
├── src/
│   ├── components/          # React UI: one Hero per page, then lists
│   ├── hooks/               # useLedger, useToast
│   ├── lib/
│   │   ├── csv.ts           # PokerNow CSV → ParsedLedger
│   │   ├── settle.ts        # Greedy + isolation + cycle detection
│   │   ├── pokernow.ts      # URL → gameId
│   │   ├── hashState.ts     # base64url state in window.location.hash
│   │   ├── money.ts         # Cent-integer money helpers
│   │   ├── clipboard.ts     # Cross-browser copy text
│   │   ├── id.ts
│   │   ├── cn.ts
│   │   ├── types.ts
│   │   └── *.test.ts        # unit tests
│   ├── styles/globals.css
│   ├── App.tsx
│   └── main.tsx
├── public/
│   ├── favicon.svg
│   └── demo-ledger.csv      # bundled demo session
├── index.html
├── wrangler.toml
└── package.json
```
