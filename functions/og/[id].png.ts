/**
 * GET /og/:id.png
 *
 * Renders a 1200×630 PNG preview of a persistent game's settlement plan
 * for chat-app unfurls. Hand-written SVG rasterized via
 * @resvg/resvg-wasm. JetBrains Mono throughout.
 *
 * Layout — by user request, the OG strips ALL chrome (no header, no
 * brand wordmark, no spotlight) and lets the ledger rows breathe:
 *   - ≤ 8 payments  → single centered column, generous vertical spacing
 *   - 9-15 payments → two columns side by side, slightly tighter dy
 * A faint "settle.andrew.ee" tag sits in the bottom-right corner. That
 * is the only thing on the canvas besides payments.
 *
 * Caching: keyed in `caches.default` by the full URL including
 * `?v=<updated_at>`, so middleware's cache-bust query parameter forces
 * a fresh render whenever the snapshot changes.
 *
 * Font: JetBrains Mono Regular, fetched from the static-asset binding
 * once per cold start and cached in module scope.
 */

import { initWasm, Resvg } from '@resvg/resvg-wasm';
import resvgWasm from '../../node_modules/@resvg/resvg-wasm/index_bg.wasm';
import { formatDollars } from '../../src/lib/money';
import { projectSettlementPlan } from '../../src/lib/persistedProjection';
import { orderPaymentsBySenderTotal } from '../../src/lib/paymentOrdering';
import { loadGame, type DbGameSnapshot, type DbPayment } from '../lib/db';
import { CORS_HEADERS, errorResponse } from '../lib/responses';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

const W = 1200;
const H = 630;
const ID_PATTERN = /^[0-9a-z]{6,16}$/i;
const MAX_DISPLAYED_PAYMENTS = 15;
const SINGLE_COLUMN_LIMIT = 8;
const FONT_PATH = '/og/JetBrainsMono-Regular.ttf';

let resvgInitialized: Promise<void> | null = null;
let cachedFontBytes: Uint8Array | null = null;

async function ensureResvgInitialized(): Promise<void> {
  if (resvgInitialized === null) {
    resvgInitialized = initWasm(resvgWasm);
  }
  await resvgInitialized;
}

async function loadFontBytes(assets: Fetcher, request: Request): Promise<Uint8Array> {
  if (cachedFontBytes) return cachedFontBytes;
  const fontUrl = new URL(FONT_PATH, request.url);
  const res = await assets.fetch(fontUrl);
  if (!res.ok) {
    throw new Error(`Font fetch failed: HTTP ${res.status}`);
  }
  const buffer = await res.arrayBuffer();
  cachedFontBytes = new Uint8Array(buffer);
  return cachedFontBytes;
}

export const onRequestGet: PagesFunction<Env> = async (ctx) => {
  const id = (ctx.params.id as string | undefined)?.trim() ?? '';
  if (!ID_PATTERN.test(id)) {
    return errorResponse(400, 'Invalid game id.');
  }

  const cache = caches.default;
  const cacheKey = new Request(ctx.request.url, ctx.request);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const snapshot = await loadGame(ctx.env.DB, id);
  if (!snapshot) {
    return errorResponse(404, `No persistent game with id "${id}".`);
  }

  // Debug knob — `?fakeN=15` swaps the snapshot's payments for N
  // synthetic ones so we can verify the two-column layout visually
  // before any real 15-payment game exists. Bypasses the cache check
  // above (the URL changes with the query param) so re-renders
  // freshly each time. NOT a security concern: read-only, idempotent,
  // and the synthetic payments don't touch D1.
  const fakeN = parseInt(
    new URL(ctx.request.url).searchParams.get('fakeN') ?? '0',
    10
  );
  const renderable = fakeN > 0 ? withSyntheticPayments(snapshot, fakeN) : snapshot;

  let pngBytes: Uint8Array;
  try {
    await ensureResvgInitialized();
    const fontBytes = await loadFontBytes(ctx.env.ASSETS, ctx.request);
    const svg = renderSvg(renderable);
    const resvg = new Resvg(svg, {
      font: {
        fontBuffers: [fontBytes],
        defaultFontFamily: 'JetBrains Mono',
        loadSystemFonts: false,
      },
      fitTo: { mode: 'width', value: W },
      background: '#000000',
    });
    pngBytes = resvg.render().asPng();
  } catch (err) {
    return errorResponse(500, `OG render failed: ${(err as Error).message}`);
  }

  const headers = new Headers();
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v as string);
  headers.set('Content-Type', 'image/png');
  headers.set('Content-Length', String(pngBytes.byteLength));
  headers.set(
    'Cache-Control',
    'public, max-age=300, s-maxage=86400, immutable'
  );

  const body = new Uint8Array(pngBytes);
  const response = new Response(body, { status: 200, headers });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
};

function escapeXml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

interface ColumnLayout {
  x: number;
  width: number;
  y0: number;
  dy: number;
  fontSize: number;
  nameChars: number;
  charW: number;
}

interface PaymentRowParams {
  layout: ColumnLayout;
  index: number;
  fromName: string;
  toName: string;
  amount: string;
  completed: boolean;
}

function renderRow({ layout, index, fromName, toName, amount, completed }: PaymentRowParams): string {
  const y = layout.y0 + index * layout.dy;
  const fromColor = completed ? '#8d8e93' : '#eb5545';
  const toColor = completed ? '#8d8e93' : '#30cf30';
  const arrowColor = completed ? '#3a3a3c' : '#8d8e93';
  const amountColor = completed ? '#8d8e93' : '#ffffff';

  const { charW } = layout;
  const nameWidth = layout.nameChars * charW;

  const fromX = layout.x;
  const arrowX = fromX + nameWidth + charW * 1.5;
  const toX = arrowX + charW * 2.0;
  const amountX = layout.x + layout.width;

  const truncatedFrom = escapeXml(truncate(fromName, layout.nameChars));
  const truncatedTo = escapeXml(truncate(toName, layout.nameChars));

  const lines = [
    `<text x="${fromX}" y="${y}" font-family="JetBrains Mono" font-size="${layout.fontSize}" font-weight="700" fill="${fromColor}">${truncatedFrom}</text>`,
    `<text x="${arrowX}" y="${y}" font-family="JetBrains Mono" font-size="${layout.fontSize}" fill="${arrowColor}">→</text>`,
    `<text x="${toX}" y="${y}" font-family="JetBrains Mono" font-size="${layout.fontSize}" font-weight="700" fill="${toColor}">${truncatedTo}</text>`,
    `<text x="${amountX}" y="${y}" font-family="JetBrains Mono" font-size="${layout.fontSize}" font-weight="700" fill="${amountColor}" text-anchor="end">${escapeXml(amount)}</text>`,
  ];

  if (completed) {
    const strikeY = y - layout.fontSize * 0.32;
    lines.push(
      `<line x1="${fromX}" y1="${strikeY}" x2="${amountX}" y2="${strikeY}" stroke="#8d8e93" stroke-width="1.5" stroke-opacity="0.6" />`
    );
  }
  return lines.join('');
}

function renderSvg(snap: DbGameSnapshot): string {
  const { players, payments } = snap;
  const nameById = new Map(players.map((p) => [p.playerId, p.nickname]));
  const orderedPayments = orderPaymentsBySenderTotal(
    payments.map((payment) => ({
      ...payment,
      fromId: payment.fromPlayerId,
      toId: payment.toPlayerId,
    }))
  ).map(({ payment }) => payment);
  const visiblePayments = orderedPayments.slice(0, MAX_DISPLAYED_PAYMENTS);
  const overflow = payments.length - visiblePayments.length;

  const rowsSvg = renderPaymentRows(visiblePayments, nameById);

  const overflowText =
    overflow > 0
      ? `<text x="${W / 2}" y="${H - 64}" font-family="JetBrains Mono" font-size="20" font-weight="600" fill="#8d8e93" text-anchor="middle">+${overflow} more payment${overflow === 1 ? '' : 's'}</text>`
      : '';

  const { isFullyBalanced } = projectSettlementPlan(snap);
  const statusMessage =
    visiblePayments.length === 0
      ? `<text x="${W / 2}" y="${H / 2}" font-family="JetBrains Mono" font-size="44" font-weight="800" fill="#8d8e93" text-anchor="middle" letter-spacing="6">${isFullyBalanced ? 'already settled.' : 'settlement pending.'}</text>`
      : isFullyBalanced
        ? ''
        : `<text x="36" y="${H - 28}" font-family="JetBrains Mono" font-size="20" fill="#8d8e93">settlement pending.</text>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#000000" />
  ${rowsSvg}
  ${overflowText}
  ${statusMessage}
  <text x="${W - 36}" y="${H - 28}" font-family="JetBrains Mono" font-size="16" font-weight="500" fill="#ffffff" fill-opacity="0.32" text-anchor="end" letter-spacing="1">settle.andrew.ee</text>
</svg>`;
}

function renderPaymentRows(
  payments: ReadonlyArray<DbPayment>,
  nameById: ReadonlyMap<string, string>
): string {
  const N = payments.length;
  if (N === 0) return '';

  const single = N <= SINGLE_COLUMN_LIMIT;
  const rows = single ? N : Math.ceil(N / 2);
  const fontSize = N <= 5 ? 44 : single ? 36 : 28;
  const dy = N <= 5 ? 76 : single ? 64 : 50;
  const width = single ? 960 : 510;
  const gutter = 50;
  const x = (W - (single ? width : width * 2 + gutter)) / 2;
  const y0 = (H - rows * dy) / 2 + fontSize;

  // Monospace char width is roughly fontSize * 0.6 for JetBrains Mono.
  const charW = fontSize * 0.6;
  const amounts = payments.map((p) => formatDollars(p.amountCents));
  const amountChars = Math.max(...amounts.map((amount) => amount.length));
  const arrowAndGapChars = 1.5 + 2 + 1;
  const available = Math.floor((width / charW - amountChars - arrowAndGapChars) / 2);
  const nameChars = Math.max(1, Math.min(single ? 11 : 8, available));
  const left = { x, width, y0, dy, fontSize, nameChars, charW };
  const right = { ...left, x: x + width + gutter };

  return payments
    .map((p, i) =>
      renderRow({
        layout: i < rows ? left : right,
        index: i % rows,
        fromName: nameById.get(p.fromPlayerId) ?? p.fromPlayerId,
        toName: nameById.get(p.toPlayerId) ?? p.toPlayerId,
        amount: amounts[i]!,
        completed: p.completedAt !== null,
      })
    )
    .join('');
}

function withSyntheticPayments(snap: DbGameSnapshot, n: number): DbGameSnapshot {
  const cap = Math.min(n, MAX_DISPLAYED_PAYMENTS);
  const payments: DbPayment[] = [];
  const players = snap.players.slice();
  const haveByName = new Map(players.map((p) => [p.playerId, p]));
  for (let i = 0; i < cap; i++) {
    const fromId = `synth_from_${String(i).padStart(2, '0')}`;
    const toId = `synth_to_${String(i).padStart(2, '0')}`;
    const fromName = `LoserMcGee${String(i + 1).padStart(2, '0')}`;
    const toName = `Winner${String(i + 1).padStart(2, '0')}`;
    if (!haveByName.has(fromId)) {
      players.push({ playerId: fromId, nickname: fromName, netCents: 0 });
    }
    if (!haveByName.has(toId)) {
      players.push({ playerId: toId, nickname: toName, netCents: 0 });
    }
    payments.push({
      id: `synth_p_${i}`,
      fromPlayerId: fromId,
      toPlayerId: toId,
      amountCents: 1500 + i * 250,
      forced: false,
      position: i,
      completedAt: i % 4 === 3 ? Date.now() : null,
      completedBy: i % 4 === 3 ? 'tester' : null,
    });
  }
  return { ...snap, players, payments };
}
