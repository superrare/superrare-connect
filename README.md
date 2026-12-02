# @rareprotocol/connect

Public browser SDK for starting SuperRare-hosted Connect flows from external websites.

SuperRare Connect handles wallet connection, checkout, buys, bids, mints, auction settlement, Liquid Edition trades, wallet-to-wallet transfers, payment, and transaction execution on SuperRare-controlled origins. Integrator sites use this SDK to create hosted intents, open them in their own window, and read intent status. Auth helpers are available, but checkout, buy, bid, mint, settle, transfer, and status flows do not require an authenticated Connect session.

## Install

```sh
pnpm add @rareprotocol/connect
```

Version `0.12.0` adds `display: 'redirect'` (full-page navigation instead of a window, for browsers that block popups), accepts `display: 'embed'`, and binds every login to a PKCE (S256) verifier. Install the stable channel with `pnpm add @rareprotocol/connect@latest`; the `beta` npm tag remains a separate opt-in channel.

Upgrading from `0.11.x`:

- `auth.login()` results include `{ status: 'redirected' }`, returned only with `display: 'redirect'`. Exhaustive `switch` statements over the result need that case.
- Every login, popup, embed, or redirect, needs Web Crypto (`crypto.subtle`, a secure context) for its PKCE verifier, even with a custom `createState`. `PendingConnectAuth` gains `codeVerifier`.
- Passing `embed` without `display` still selects embedded display but is deprecated; set `display: 'embed'` with the `embed` adapter. An explicit `display` always wins.

```ts
import { createSuperRareClient } from '@rareprotocol/connect';

const superrare = createSuperRareClient();
```

For staging or local testing, pass the Rare API URL explicitly:

```ts
const superrare = createSuperRareClient({
  apiUrl: 'https://rare-api-bc4d-784573620320.us-east1.run.app',
  connectUrl: 'https://connect-com-bc4d-784573620320.us-east1.run.app',
});
```

## Studio Games, Credits, And Leaderboards (Beta)

For a cloneable, multi-game organizer setup, use [Studio Games Example](https://github.com/superrare/studio-games-example) and its [organizer runbook](https://github.com/superrare/studio-games-example/blob/main/docs/organizer-runbook.md). That standalone repository consumes the published SDK and owns the game clients, server verifiers, shared-credit setup, deployment instructions, and recovery workflow; keep game-template development there rather than adding another copy to this SDK repository.

**Studio permissions:** An authenticated organizer can create and manage their own credit groups with an `apps`-scoped CLI token; only an app's creator can publish its verifier and scoring events. The organizer workflow does not require a separate organizer-approval step, beta API key, or database/service-role credentials. Follow the standalone runbook for the deployed integration and current release requirements.

Games use an explicit Studio origin; `studioUrl` is not the Rare/Connect API URL. A free game does not need a credit group:

```ts
const superrare = createSuperRareClient({
  studioUrl: 'https://studio.example',
});
const game = superrare.games.forGame({ appId: 'your-studio-product-uuid' });
const freeStartKey = crypto.randomUUID();
const started = await game.start({ clientBuildId: 'web-2026-10-06', idempotencyKey: freeStartKey });
```
Pass the same `idempotencyKey` when retrying an unresolved free start.

For a Studio-configured credit-gated game, include its group. Your app owns the connection UI: explicitly sign in with `superrare.auth.login()` when needed, then call `game.connect()` from your **Connect game** action. With no valid cached authorization, `connect()` exchanges current Connect access through Studio API; it never opens a popup or iframe, requests consent, buys credits, or starts a play.

The SDK persists validated game authorization by Studio origin, app, credit group, and actual browser origin in its configured storage (browser `localStorage` by default). On page load, `game.getAuthorization()` restores valid authorization without network access or UI; it returns `undefined` when none is saved, access has expired, or a different wallet is signed in. A valid cached authorization can still be reused after SuperRare logout. Switching to a different signed-in wallet requires an explicit `game.connect()` for that wallet; the SDK preserves pending purchases and paid-start attempts. A Studio `401` rejects that game token; only an explicit `game.connect()` exchanges signed-in access for a renewal.
`GameAuthorization` values returned by `connect()` and `getAuthorization()` are snapshots; changing a returned object does not modify the SDK's cached credential. Clients re-read persisted authorization before reusing it. A Studio `401` records a token-scoped rejection that other clients sharing readable storage observe, without deleting a concurrently renewed authorization. Invalid or expired stored records are ignored and replaced on the next successful connection. Disabled or failing persistence keeps authorization and rejection state in memory only; it cannot synchronize other clients.

The SDK posts to `studioUrl/api/v1/credit-groups/:groupId/apps/:appId/authorizations` with `Authorization: ConnectSession <current access token>` and JSON `{ appOrigin: actualBrowserOrigin }`. The browser supplies `Origin`; Studio requires it to match the body and the approved app/group registry. Do not proxy or manufacture that header. In a browser, an `initiatingOrigin` option that differs from the actual origin is rejected. The response is `{ version: '1', issuedAt: '<server ISO timestamp>', authorization: GameAuthorization }`; the SDK validates app, group, origin, wallet address, and expiry before saving. Authorization cannot outlive the Connect access session, and its lifetime measured from Studio's `issuedAt` must be positive and at most 15 minutes. Both timestamps use Studio's clock, so a slightly slow browser clock does not reject an otherwise valid 15-minute authorization. Local expiry checks remain in place. Deploy Studio's additive `issuedAt` response field before using this SDK build; missing or malformed issuance timestamps are rejected, not guessed from the browser clock. No token-format or saved-authorization migration is needed. Non-browser integrations must provide an explicit `initiatingOrigin` and a transport/environment that satisfies Studio's origin rules.

The vanilla example ignores superseded terms responses and prevents delayed page-load restoration from replacing a newer connection or recovery error. Keep the same latest-request ownership rule in your integration when refreshing terms concurrently.

Your game—not the SDK—owns one-play consent. Fetch authoritative terms with `getTerms()`, display the title and credit cost, and offer **Play — spend N credits**. That priced click is the approval and may call `requestConsent` directly; no extra confirmation screen or SDK confirmation popup is needed:

```ts
const paidGame = superrare.games.forGame({
  appId: 'your-studio-product-uuid',
  groupId: 'your-credit-group-uuid',
});
const startParams = { clientBuildId: 'web-2026-10-06' };
let displayedTerms: Awaited<ReturnType<typeof paidGame.getTerms>> | undefined;
let pendingAttempt: {
  idempotencyKey: string;
  fingerprint: string;
  expectedCredits: number;
  clientBuildId: string;
} | undefined;

connectButton.addEventListener('click', async () => {
  await paidGame.connect(); // Explicit initial connection or renewal only.
  displayedTerms = await paidGame.getTerms();
  termsText.textContent = `${displayedTerms.title}: ${displayedTerms.credits} credits per play`;
  playButton.textContent = `Play — spend ${displayedTerms.credits} credits`;
});

playButton.addEventListener('click', async () => {
  if (displayedTerms === undefined || pendingAttempt !== undefined) return;
  pendingAttempt = {
    ...startParams,
    idempotencyKey: crypto.randomUUID(),
    fingerprint: JSON.stringify(startParams),
    expectedCredits: displayedTerms.credits,
  };
  // Retain this caller-owned key and exact confirmed binding while unresolved.
  // requestConsent saves the attempt before issuance and its consent before start.
  const { consent, recovery } = await paidGame.requestConsent(pendingAttempt);
  if (recovery === 'memory') {
    recoveryText.textContent = 'Keep this page open: reload recovery is unavailable.';
  }
  const started = await paidGame.startWithConsent({ ...pendingAttempt, consent });
  pendingAttempt = undefined; // Clear only after an observed successful start.
  // Use started.session to run this play; do not expose its token in the UI/logs.
});

recoverButton.addEventListener('click', async () => {
  if (pendingAttempt === undefined) return;
  const started = await paidGame.recoverStart(pendingAttempt);
  pendingAttempt = undefined;
  // This recovers the original play, not a new round.
});
```

Attach error handling to these handlers in your game (see the vanilla example). Keep the caller-owned attempt key available for `recoverStart({ idempotencyKey })`, including across reloads when recovery storage works. `requestConsent` returns `recovery: 'persistent' | 'memory'`: persistent means the SDK saved the attempt/consent for recovery; disabled or failing storage falls back to memory and requires keeping the same client/page alive. Persist the caller's non-secret key separately; never put authorization, consent, or session credentials in URLs or logs. `recoverStart` also retries a saved consent issuance whose response was lost, using the current game authorization without opening a window. It preserves the original start parameters, fingerprint, and confirmed cost.

When a saved consent has expired and valid scoped authorization is available, `recoverStart` asks Studio about the original consent before submitting a start. A `401 CREDIT_GROUP_PAID_CONSENT_REQUIRED` also triggers that same-key check when authorization is available. Consumed attempts stay bound to their original key; token-only recovery remains available if scoped game authorization has expired. A client clock or consent expiry alone never proves that no credit was used.

An uncached signed-out `connect()` rejects with `ConnectSessionRequiredError`; the app may offer an explicit login before retrying. Expired responses reject with `GameConnectionError` code `expired`; malformed, incorrectly bound, or overlong responses use `invalid_authorization`, and session replacement during an exchange uses `authorization_required`. These failures never fall back to hosted authorization UI or silently retry. Saved game authorization can remain usable after logout until it expires or Studio rejects its token, but cannot select a different signed-in wallet's game account. Studio HTTP failures reject with `SuperRareConnectApiError`; inspect `status` and optional `code`, not message text (`401 CONNECT_UNAUTHORIZED`, `403 FORBIDDEN` / `CREDIT_GROUP_APP_NOT_APPROVED`, or `503 CONNECT_UNAVAILABLE`, for example). A rejected token does not delete a concurrent renewal. Preserve pending purchases and paid-start attempts while requiring a new explicit connection.

On `409 CREDIT_GROUP_COST_CHANGED`, refresh terms and obtain visible confirmation of the new cost; never silently accept a higher cost. `409 CREDIT_GROUP_CONSENT_EXPIRED` proves a matched consent expired unused. A user-initiated **Continue** may then replace that unused attempt and start a new one at the original confirmed cost, after checking current terms. The reference example archives the unused attempt before saving its replacement; page load and background refresh never do this. A reused-key binding error must not be repaired by silently creating a key. After a timeout, network failure, or `503`, retain the original key and recover that play; do not assume a charge failed. Completed/inactive paid sessions are not replayed or automatically refunded.

The short-lived, one-use consent is bound to the app, group, origin, request, wallet account, and configured cost. Consent issuance itself does not reserve or deduct credits. Studio reserves before initializing the real game session, captures exactly once after initialization, releases only a definite initialization failure, and leaves timeouts or unknown outcomes reserved for reconciliation. A ready or terminal play is never automatically refunded. The returned `PlaySession` is narrow and game-bound; broad Connect access/refresh credentials remain on Studio.

Client-provided scores are deliberately named `submitClientAssertedScore`. They are session-bound assertions, not trusted or server-validated results:

```ts
await game.submitClientAssertedScore({
  sessionToken: started.session.token,
  score: 12500,
  idempotencyKey: crypto.randomUUID(),
});
```

For server-validated games, keep the credit/auth client configured with its approved Studio service URL. Create a separate scoring client on the hosted game's origin so the platform's same-origin scoring routes issue a WebSocket URL whose origin matches the game:

```ts
const scoringGame = createSuperRareClient({
  studioUrl: window.location.origin,
}).games.forGame({ appId: 'your-studio-app-id' });

const { eventId } = await scoringGame.getActiveScoringEvent();
const topScore = await scoringGame.getServerTopScore(); // number | null; null means no completed score
const serverLeaders = await scoringGame.getServerLeaderboard(); // GameLeaderboardEntry[], at most ten scorers
const runKey = crypto.randomUUID(); // Retain with the original event and paid session for recovery.
const run = await scoringGame.startServerValidatedRun({
  sessionToken: started.session.token,
  eventId,
  idempotencyKey: runKey,
});
// Connect to run.run.webSocketUrl and send supported sequenced inputs.
// Render authoritative snapshots and the terminal result, never submit a browser-calculated final score.
```

Studio provisions and pins the uploaded root `server-verifier.js` to the published deployment and scoring event; this verifier is excluded from public assets. The Workers for Platforms coordinator advances it, applies sequenced inputs, and records its authoritative result. Hosted game origins pass `/api/v1/games/:appId` through to the platform; a local static preview alone does not provide those scoring routes. Active-event absence and unavailable reads reject rather than fabricating an event or score. Top-score reads accept only nonnegative safe integers (including PostgreSQL decimal digit strings) or `null`.

`getServerLeaderboard()` is a public read: no player login or PlaySession token is required. It returns each scorer's best completed authoritative run across all events and deployments of this app, ordered by descending score with stable tied ordering and competition ranks (`1, 1, 3`). Entries reuse `GameLeaderboardEntry`: `scoreId` identifies the winning run, `score` remains a nonnegative decimal string without numeric precision loss, `trustLevel` is always `server_verified`, `secondaryValue` is `null`, and `isCurrentPlayer` is `false`. An empty array means no completed scorers; malformed or unavailable responses reject.

Wallet leaderboard players may additionally include `ensName: string | null`. Studio resolves Ethereum-mainnet ENS and verifies that the name resolves back to the original wallet before returning it. This is display metadata only: `id`, `chainId`, scores, ranks and ordering do not change. Prefer a non-null ENS name for a wallet label, retain the full wallet address for inspection, and fall back to `displayName` when the field is absent or null. Missing server configuration, RPC errors and bounded lookup deadlines do not make scores unavailable. Session identities need not include this optional field.

Pass both `from` and `to` to request a weekly or other explicit time window:

```ts
const weeklyLeaders = await game.getServerLeaderboard({
  from: '2026-10-19T00:00:00Z',
  to: '2026-10-26T00:00:00Z',
});
```

Bounds must be valid ISO timestamps with an explicit timezone and `from < to`. Studio uses each completed run's database-recorded completion time: `from` is inclusive and `to` is exclusive. It filters all matching runs before selecting each scorer's best run and ranking the top ten, so an older all-time best cannot hide a valid weekly score. Offset and fractional-second precision are preserved in the request. Omitting the bounds keeps all-time standings; `getServerTopScore()` also remains all-time. Weekly boundaries/timezones are chosen by the caller, not inferred from a player's browser clock. These reads require the corresponding Studio time-window API and migration `087_server_game_leaderboard_time_window.sql`; they do not reset scores or automate prizes.

Windowed responses must acknowledge the exact requested bounds. The SDK rejects missing or mismatched acknowledgements, including an older API that silently ignores range parameters and returns all-time standings; it never filters an all-time top ten locally as a substitute.

After a lost run-start response or socket disconnect, re-post the **original event, run key, and paid PlaySession token** using `startServerValidatedRun`; the platform returns the existing run with a fresh one-use socket ticket. Do not start another paid play to recover that run.

Community/default leaderboard reads use the same game client but can include historical unverified or client-asserted scores. They are not a substitute for the authoritative server leaderboard:

```ts
const leaders = await game.getLeaderboard({ leaderboardKey: 'default', limit: 25 });
const mine = await game.getMyBest({ sessionToken: started.session.token });
await game.complete({ sessionId: started.session.id, sessionToken: started.session.token });
```

With a `groupId`, `game.credits` exposes balance and the immutable purchase quote/claim/recovery endpoints. A quote includes its `currency`, `tokenAddress`, `packPriceAtomic`, and `packCredits`: ETH quotes have a null token address and use wei (18 decimals); USDC quotes include the configured token address and use six-decimal atomic units. The SDK does not execute payment: send the exact quoted ETH or USDC transfer with a wallet separately, then pass its transaction hash to `claimPurchase`. Retrying the same quote/hash is safe.

Upgrading from `0.9.x`: credit-purchase quotes replace `usdcAddress` with `currency` and nullable `tokenAddress`. Update payment rendering and transfer construction to use the immutable quote's asset and decimals; do not assume every pack is USDC. This contract change is released as `0.10.0`.

## Browser Embed

```html
<script src="https://cdn.example.com/superrare-connect.global.js"></script>
<script>
  const superrare = SuperRareConnect.createSuperRareClient();

  document.querySelector('#buy').addEventListener('click', function () {
    superrare.actions.buy({
      target: {
        kind: 'erc721-direct-listing',
        chainId: 11155111,
        contract: '0x252f829f6ea6623c883d6f433dc6999b94817419',
        tokenId: '1'
      },
      expected: { currency: 'ETH', price: '1000000000000' },
      returnPath: '/buy/complete',
    });
  });
</script>
```

The global bundle exposes:

```ts
SuperRareConnect.createSuperRareClient
SuperRareConnect.normalizeReturnPath
SuperRareConnect.resolveConnectIntentOutcome
```

ESM CDN-style usage:

```html
<script type="module">
  import { createSuperRareClient } from 'https://cdn.example.com/@rareprotocol/connect/index.js';

  const superrare = createSuperRareClient();
</script>
```

## Embedded Hosted Login And Checkout

Set `display: 'embed'` and pass an `embed` adapter to run hosted Connect login, checkout, actions, and offers in a merchant-owned iframe. Popup mode remains the default. The SDK owns intent creation, callback verification, and status reconciliation; your adapter owns the iframe DOM and dismissal. The public adapter types are `ConnectEmbedOptions` and `ConnectEmbedWindow`.

Create `#connect-embed`, `#connect-status`, and a `#sign-in` button before this script:

```ts
import { createSuperRareClient, ConnectEmbedUnavailableError } from '@rareprotocol/connect';

const container = document.querySelector('#connect-embed');
const status = document.querySelector('#connect-status');
if (container === null || status === null) throw new Error('Missing Connect embed elements.');

const superrare = createSuperRareClient({
  display: 'embed',
  embed: {
    open(url) {
      const frame = document.createElement('iframe');
      frame.title = 'SuperRare Connect';
      frame.allow = 'payment';
      frame.style.width = '100%';
      frame.style.height = '720px';
      container.append(frame);
      const messageSource = frame.contentWindow;
      if (messageSource === null) {
        frame.remove();
        return null;
      }
      frame.src = url;
      return {
        messageSource,
        get closed() { return !frame.isConnected; },
        close() { frame.remove(); },
        location: { replace(nextUrl) { frame.src = nextUrl; } },
      };
    },
    onUnavailable(error) {
      status.textContent = `${error.code}: restart explicitly with a fresh popup login.`;
    },
  },
});

document.querySelector('#sign-in')?.addEventListener('click', async () => {
  try {
    const result = await superrare.auth.login();
    status.textContent = result.status;
  } catch (error) {
    status.textContent = error instanceof ConnectEmbedUnavailableError
      ? 'Embedded storage is unavailable. Offer a new popup or redirect login.'
      : 'Login failed.';
  }
});
```

- `display` accepts `'popup'` (default), `'redirect'`, or `'embed'`, and an explicit `display` always wins over the `embed` adapter. `display: 'embed'` without an adapter throws when the client is created.
- **Deprecated:** passing `embed` without `display` still selects embedded display, so existing clients keep working. That implicit switch will be removed in a future major version; always set `display: 'embed'` with the adapter.
- The adapter opens a blank frame synchronously. The SDK subscribes before assigning the hosted URL with `display=embed`; `messageSource` must be that exact iframe's `contentWindow`. Browser message events are used by default; non-browser hosts can inject `embed.messageEvents`.
- Call `auth.login()`, `checkout.start()`, `actions.transfer()` and other hosted methods normally. `transfer.beforeOpen(intent)` still finishes before the iframe navigates, allowing your backend to record the intent before checkout is shown.
- Auth callbacks require the hosted origin, frame source, intent ID, and original state. Terminal outcomes are reconciled through authoritative API reads, not frontend payment crediting. `onIntentSettled` retains its existing status contract, including possibly non-terminal state after dismissal; check status and reconcile purchases on your backend.
- Successful login and authoritative terminal outcomes leave dismissal to the merchant. Remove the iframe to dismiss it; legacy login checks the API for a missed completion before returning `cancelled`, while opt-in [browser delivery](#browser-verified-login-opt-in) never claims a result. Intent creation, `beforeOpen`, navigation, subscription, or login exchange failures clean up the adapter and reject the operation; the original failure is preserved.
- `superrare-connect:embed-unavailable` invokes `embed.onUnavailable` with `ConnectEmbedUnavailableError` (`code: 'embed_unavailable'`, `intentId`). An embedded login also rejects with that error; an already-created action stops its watcher without reporting a fabricated completion. The SDK never silently switches display. A user-initiated restart must use a separate client and a fresh intent, never the consumed iframe URL: `display: 'popup'`, or `display: 'redirect'` where popups are blocked too (for example wallet in-app browsers).
- Browser-delivered login can restart explicitly in a fresh popup with the same `authDelivery: 'browser'` option, but cannot restart as redirect or silently switch to legacy delivery.
- **Studio `game.connect()` is API-only**, including on an embedded client. Use the existing embedded `auth.login()` separately if signed out; connecting never creates a hosted game-authorization URL or starts a paid play.
- Use an HTTPS merchant origin; HTTP loopback origins are supported for local development. The SDK creates intents directly against `apiUrl` from the merchant browser so the browser's `Origin` matches `initiatingOrigin`; configure CORS and the matching `connectUrl` rather than proxying an untrusted body origin.
- Embedded sessions use the hosted app's partitioned cookies and can be unavailable in some browsers. Reown, OAuth, external wallets, and provider confirmations retain their own UI. Do not impose an opaque iframe sandbox; preserve the script, same-origin, form, popup, and payment permissions required by the hosted providers. Arbitrary merchant embedding accepts framing/clickjacking risk; origin-bound messages do not make the surrounding merchant UI trustworthy.

## Anonymous ERC-721 Buy

Use the Rare Protocol SDK to fetch saleable Sepolia artworks, then pass the selected listing into SuperRare Connect:

```ts
import { createRareClient } from '@rareprotocol/rare-cli/client';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';

const rare = createRareClient({
  publicClient: createPublicClient({
    chain: sepolia,
    transport: http(),
  }),
});

const artworks = await rare.search.nfts({
  hasListing: true,
  listingType: 'SALE_PRICE',
  perPage: 12,
  sortBy: 'priceAsc',
});

const artwork = artworks.data.find((nft) => nft.type === 'ERC721');
if (artwork === undefined) throw new Error('No saleable Sepolia ERC-721 artwork found.');

const listing = artwork.market.listings.find((marketListing) => marketListing.type === 'SALE_PRICE');
if (listing === undefined) throw new Error('Selected artwork is not currently listed.');

const intent = await superrare.actions.buy({
  target: {
    kind: 'erc721-direct-listing',
    chainId: Number(artwork.chainId),
    contract: artwork.contractAddress,
    tokenId: artwork.tokenId,
  },
  expected: {
    currency: listing.price.currency.symbol,
    price: listing.price.cryptoAmount,
  },
  returnPath: '/buy/complete',
});
```

No login or Connect session is required. The hosted SuperRare flow handles wallet, payment, and transaction execution.

## ERC-1155 Checkout

`checkout.start` follows the Rare API `erc1155-checkout` target contract. Use `actions.buy` for ERC-721 direct or batch listing purchases.

```ts
const intent = await superrare.checkout.start({
  target: {
    kind: 'erc1155-checkout',
    chainId: 11155111,
    items: [
      {
        kind: 'listing',
        contract: '0x1234567890123456789012345678901234567890',
        seller: '0x2222222222222222222222222222222222222222',
        tokenId: '123',
        quantity: '1',
        expected: { currency: 'ETH', unitPrice: '1.2' },
      },
    ],
  },
  returnPath: '/thanks',
});

const checkout = await superrare.checkout.getStatus({
  sessionId: 'connect_checkout_session_123',
});
```

## Anonymous ERC-721 Bid And Mint

```ts
await superrare.actions.bid({
  target: {
    kind: 'erc721-reserve-auction',
    chainId: 11155111,
    contract: '0x345ea85bc5391a55a46c9508727b37da2227b41e',
    tokenId: '4',
  },
  // Bid amounts are the currency's raw base units (wei for ETH), like offer
  // amounts: '1200000000000000000' is 1.2 ETH. Rare API rejects decimals.
  bid: { currency: 'ETH', amount: '1200000000000000000' },
  returnPath: '/bid/complete',
});

// Scheduled (no-reserve) auctions take the same target shape. Rare API reads
// the auction on-chain and refuses the intent before the auction starts
// (`AUCTION_NOT_STARTED`) or after it ends (`AUCTION_ENDED`). Only the first
// bid is checked against the auction's minimum; the increment over an
// existing bid is enforced by the auction contract, so compute the next valid
// bid with `@rareprotocol/rare-sdk` `auction.status()` before starting one.
await superrare.actions.bid({
  target: {
    kind: 'erc721-scheduled-auction',
    chainId: 11155111,
    contract: '0x345ea85bc5391a55a46c9508727b37da2227b41e',
    tokenId: '4',
  },
  bid: { currency: 'ETH', amount: '1200000000000000000' },
  returnPath: '/bid/complete',
});

await superrare.actions.mint({
  target: {
    kind: 'erc721-release',
    chainId: 11155111,
    contract: '0xb15272403dfd1e5efbe6f2dec12516d7947e2a1e',
  },
  purchase: { quantity: '1', currency: 'ETH', unitPrice: '1.2' },
  returnPath: '/mint/complete',
});
```

The SDK never accepts arbitrary calldata, contract instructions, private keys, API secrets, or wallet-provider objects from integrators.

## Payment Methods

Every action except `transfer` accepts an optional `payment` hint (transfers are wallet-only, see [Transfers](#transfers); Liquid Edition trades accept only `{ method: 'wallet' }`, see [Liquid Editions](#liquid-editions)). Set `payment: { method: 'wallet' }` to keep the hosted checkout wallet-only: the hosted page never offers card payment, and Rare API refuses card preparation for the intent.

**Wallet-only is required when the sale settles on a custom contract whose mint or transfer logic depends on the receiving wallet** — for example a mint that binds a pre-registered artwork to the collector's address. Card settlement executes through a SuperRare buy-proxy that receives the asset itself and re-transfers it to the buyer, so the on-chain receiver is the proxy, not the buyer; such sales revert only after the card was charged. If your contract keys anything on the `mintTo` / transfer receiver, always create its intents wallet-only:

```ts
await superrare.actions.mint({
  target: {
    kind: 'erc721-release',
    chainId: 11155111,
    contract: '0xb15272403dfd1e5efbe6f2dec12516d7947e2a1e',
  },
  purchase: { quantity: '1', currency: 'ETH', unitPrice: '0.042' },
  payment: { method: 'wallet' },
  returnPath: '/mint/complete',
});
```

Omit `payment` on marketplace actions to let the hosted checkout offer every method the listing supports.

## Anonymous Auction Settlement

Settling an ended reserve auction is permissionless: anyone can trigger it, and the outcome (winning bidder, amount, transfer) is already fixed on-chain, so no expected terms are supplied. Rare API resolves the ended auction across both auction houses and pins the settlement details into the hosted intent; the hosted page submits the `settleAuction` transaction from the connected wallet.

```ts
await superrare.actions.settle({
  target: {
    kind: 'erc721-reserve-auction',
    chainId: 11155111,
    contract: '0x345ea85bc5391a55a46c9508727b37da2227b41e',
    tokenId: '4',
  },
  returnPath: '/settle/complete',
});
```

Intent creation fails when the auction has not ended, has no winning bid, or was already settled.

## Liquid Editions

A Liquid Edition is an ERC-20 token traded against a Uniswap v4 pool through SuperRare's LiquidRouter. `actions.buy` with a `liquid-edition` target spends an exact amount of ETH, RARE, or USDC and receives at least a minimum of the edition's token. `actions.sell` delivers an exact amount of the token and receives at least a minimum of ETH, RARE, or USDC. The hosted window re-quotes the trade, asks for the ERC-20 approval when paying or selling a token, and submits the trade from the connected wallet.

Amounts are raw base-unit strings: 18 decimals for the Liquid Edition token, ETH, and RARE (`'10000000000000000'` is 0.01), 6 decimals for USDC (`'25000000'` is 25 USDC). The SDK rejects decimals, zero, and leading zeros with `ConnectActionValidationError` before any window opens.

```ts
import type { ConnectLiquidEditionTarget } from '@rareprotocol/connect';

const liquidEdition: ConnectLiquidEditionTarget = {
  kind: 'liquid-edition',
  chainId: 1,
  contract: '0x…', // the Liquid Edition token
};

// Buy: spend exactly this much, receive at least the pinned minimum of the token.
await superrare.actions.buy({
  target: liquidEdition,
  spend: { currency: 'ETH', amount: '10000000000000000' }, // 0.01 ETH
  returnPath: '/liquid/complete',
});

await superrare.actions.buy({
  target: liquidEdition,
  spend: { currency: 'RARE', amount: '25000000000000000000' }, // 25 RARE
  maxSlippageBps: 100, // accept up to 1% below the quote
});

await superrare.actions.buy({
  target: liquidEdition,
  spend: { currency: 'USDC', amount: '25000000' }, // 25 USDC
});

// Sell: deliver exactly this much of the token, receive at least the pinned minimum.
await superrare.actions.sell({
  target: liquidEdition,
  sell: { amount: '40000000000000000000' }, // 40 tokens
  receive: { currency: 'ETH' },
});

await superrare.actions.sell({
  target: liquidEdition,
  sell: { amount: '40000000000000000000' },
  receive: { currency: 'RARE' },
  minReceived: '270000000000000000000', // at least 270 RARE
});

await superrare.actions.sell({
  target: liquidEdition,
  sell: { amount: '40000000000000000000' },
  receive: { currency: 'USDC' },
  minReceived: '60000000', // at least 60 USDC
});
```

The minimum received is pinned when the intent is created. Rare API quotes the whole route on-chain and stores the result in the intent's resolved terms: `amount` and `currency` are what the user delivers (for a sell, `currency` is the token address), `outputCurrency`, `estimatedAmountOut`, and `minAmountOut` are what they receive. The hosted window refuses to submit when the live quote has fallen below `minAmountOut`, and the router reverts the whole trade rather than deliver less, so the user never receives less than that minimum.

- Without `minReceived`, the minimum is the quote less `maxSlippageBps`: an integer from `1` to `500` basis points, default `50` (0.5%), maximum `500` (5%).
- With `minReceived` (base units of what the user receives: the token for a buy, the receive currency for a sell), it is the minimum as given and `maxSlippageBps` does not apply. Rare API refuses a `minReceived` above the live quote with `TERMS_STALE` (409), and one more than 5% below it with `INVALID_REQUEST` (400); both reject the call with `SuperRareConnectApiError`.

Liquid Edition trades are wallet-only: `payment` accepts only `{ method: 'wallet' }` (TypeScript rejects `'card'`), and Rare API refuses card payment for these intents with `INVALID_REQUEST`.

Liquid Editions trade on Ethereum mainnet (`chainId: 1`) and Sepolia (`11155111`). Production Connect executes both; for Sepolia pass a `liquid-edition` target on `chainId: 11155111` (see [Testing on Sepolia](#testing-on-sepolia)).

## Transfers

`actions.transfer` asks the user to send an exact amount of ETH or USDC from their wallet to a wallet you name, for example to pay for off-chain goods such as game credits. The user signs in and confirms in the hosted window, which shows the amount, the network, and the full destination address before anything is sent.

```ts
await superrare.actions.transfer({
  chainId: 1,
  to: '0x52908400098527886E0F7030069857D2E4169EE7',
  currency: 'USDC',
  amount: '25000000', // 25 USDC
  returnPath: '/credits/complete',
  beforeOpen: async ({ intentId }) => {
    const response = await fetch('/api/orders/order_123/transfer-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intentId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('Could not link the payment to the order.');
  },
});
```

`beforeOpen` runs after the intent is created and before the hosted window shows the transfer. The window stays blank until `beforeOpen` resolves, so bound its work with a timeout. If `beforeOpen` throws, the SDK closes the window and `actions.transfer` rejects with that error, so the hosted window never shows a transfer your backend has not recorded.

- Chains: Ethereum mainnet (`1`), Base (`8453`), Sepolia (`11155111`) and Base Sepolia (`84532`) are supported; each hosted Connect deployment enables a subset. Production executes mainnet and Sepolia (see [Testing on Sepolia](#testing-on-sepolia)). On a chain the deployment does not enable, the hosted window shows the transfer as not available.
- Currencies: `ETH` and `USDC`.
- `amount` is a raw base-unit string, like bid and offer amounts: wei for ETH (`'50000000000000000'` is 0.05 ETH) and 6 decimals for USDC (`'25000000'` is 25 USDC). The SDK rejects decimals, zero, leading zeros, and non-string amounts with `ConnectActionValidationError` (`code: 'invalid_amount'`) before any window opens.
- `to` must be a `0x`-prefixed, 40-hex-character address other than the zero address; the SDK rejects anything else with `ConnectActionValidationError` (`code: 'invalid_address'`) before any window opens.
- Wallet-only: there is no `payment` option and the hosted window never offers card. The user pays from the wallet they sign in with, and the hosted window keeps the confirm button disabled while that wallet cannot cover the amount.
- Rare API rejects the call with `SuperRareConnectApiError` (`status` 400) for a chain outside those four, an invalid or zero address as `to`, an unknown currency, or a card payment or `payment.recipient` sent to the API directly.
- Rare API accepts transfer intents on all four chains in every deployment, so a testnet intent created against production can still be completed by calling the API directly. Always compare `terms.chainId` with the order.

### Verifying a transfer before crediting

The user controls the page, so nothing it reports proves a payment: not the `actions.transfer` result, not `onIntentSettled`, and never an amount or chain sent from the page. Grant goods only from your backend, based on the intent it reads itself:

1. The page calls `actions.transfer` and sends the `intentId` to your backend from `beforeOpen`, as in the example above. The backend records it against the pending order: player, product, and the expected `recipient`, `amount`, `currency`, and `chainId`. Always create the intent from the page: SDK actions need a page, and the SDK cannot open an intent it did not create.
2. Treat `onIntentSettled` only as a hint to check. The backend reads the intent itself with `GET /v1/connect/intents/:intentId`, or with `intents.get` server-side.
3. Credit only when all of these hold:
   - `status === 'completed'`. A `processing` intent can already carry an unverified `result.transactionHash`; never credit it.
   - `resolvedActionSnapshot.actionType === 'transfer'`.
   - The terms `chainId`, `recipient`, `amount`, and `currency` equal the order's. `recipient` comes back checksummed, so compare addresses case-insensitively. A testnet transfer (Sepolia or Base Sepolia) must never credit a mainnet order, and a Base transfer must never credit an Ethereum order.
   - The `intentId` was not credited before, for example with a unique constraint on the column that stores credited intent ids. `isTransferPaid` below checks everything else.

```ts
import { createSuperRareClient } from '@rareprotocol/connect';

const superrare = createSuperRareClient({ sessionStorage: false });

type TransferOrder = {
  intentId: string;
  chainId: 1 | 8453 | 11155111 | 84532;
  recipient: string;
  currency: 'ETH' | 'USDC';
  amount: string;
};

async function isTransferPaid(order: TransferOrder): Promise<boolean> {
  const intent = await superrare.intents.get({ intentId: order.intentId });
  const snapshot = intent.resolvedActionSnapshot;

  return (
    intent.status === 'completed' &&
    snapshot?.actionType === 'transfer' &&
    snapshot.terms.chainId === order.chainId &&
    snapshot.terms.recipient?.toLowerCase() === order.recipient.toLowerCase() &&
    snapshot.terms.amount === order.amount &&
    snapshot.terms.currency === order.currency
  );
}
```

A `completed` transfer means SuperRare verified on-chain that the wallet signed in to the hosted window at confirmation paid exactly `amount` of `currency` to `recipient` on `chainId`, in a transaction mined after the intent was created. One transaction completes at most one transfer per paying wallet; a smart-account bundle that carries several payers' transfers completes one intent for each.

If the intent is still `processing` when your backend reads it and it already carries `result.transactionHash` (the player closed the window, or confirmation took longer than usual), keep reading it: each read lets SuperRare re-verify the payment on-chain and complete the intent. Such a transfer stays readable for 24 hours after the intent's `expiresAt`, and a `completed` transfer is kept for the same 24 hours, so read and record it within that window. A transfer whose hash was not recorded before the intent expired is not completed automatically: the wallet approved it after the intent expired, the player closed the window before approving, or the player sped it up in their wallet after the window stopped watching.

## Intent Status

```ts
import { resolveConnectIntentOutcome } from '@rareprotocol/connect';

const intent = await superrare.intents.get({
  intentId: 'connect_intent_123',
});

const outcome = resolveConnectIntentOutcome(intent);
```

`outcome.kind` is `pending`, `completed`, or `failed`.

`intent.type` and the snapshot's `actionType` and `targetKind` can carry values added to Rare API after your SDK version, so handle an unrecognized value instead of assuming the list is closed.

## Optional Auth Flow

Auth is available for integrations that need a Connect session or `user.me()`. It is not required for checkout, buy, bid, mint, transfer, or intent status.

By default, `auth.login()` runs the login in a small centered window: the user authenticates on SuperRare Connect, the window closes itself, and the promise resolves with the session — including the authenticated wallet address — plus the signed-in user's profile. Your page never navigates away. For a same-page login, see [Redirect login](#redirect-login).

```ts
const result = await superrare.auth.login();

if (result.status === 'authenticated') {
  result.session.address; // the authenticated wallet
  result.user?.username;  // profile info; undefined if the lookup failed
}
```

Call it directly from a click handler so the browser allows the window. Possible results:

- `authenticated` — the session is stored and `auth.onChange` listeners fired; `user` carries `address`, `username`, `fullName`, and `avatarUri` when the profile lookup succeeds.
- `cancelled` — the user closed the window before signing in, or a logout/newer login on this client landed before the session was committed. (A logout *after* the session was committed — e.g. during the profile lookup — resolves `authenticated`; the login succeeded and the later logout clears the session.)
- `expired` — the login intent expired while the window was open.

When the window cannot be opened at all (a popup blocker, or a call outside a user gesture), `auth.login()` rejects with `ConnectPopupBlockedError` before any intent is created — there is no same-page fallback.

Only one login runs at a time per client: the SDK holds a single session, so calling `login()` again while one is in flight joins the running login instead of opening a second window. A concurrent call with a different `authDelivery` rejects instead of joining. If the backend stops responding after the callback arrives, the call rejects rather than hanging. `auth.loginWithPopup()` remains as a deprecated alias of `auth.login()`.

For legacy login (no `authDelivery` option), iOS Safari can suspend the page the moment the hosted window takes focus, which has two consequences the SDK covers for you. First, the callback the hosted page posts when the login completes may never arrive: legacy login therefore also claims its result from Rare API whenever the page becomes visible again or the hosted window is found closed, and a closed window is reported as `cancelled` only once Rare API confirms nothing completed. Second, `auth.login()` opens the window first and navigates it once the intent exists; if the page is suspended before that round trip finishes, the window stays blank. To rule that out for legacy login, create the intent ahead of the tap with `auth.prepareLogin()` (on page load, or when the person is about to tap): the next `auth.login()` with the same params then opens the window already pointed at the hosted page, inside the gesture, with no round trip in between. A prepared login lasts as long as its intent (about fifteen minutes) and is dropped after a logout; `login` creates a fresh intent when none is usable.

```ts
await superrare.auth.prepareLogin();

button.addEventListener('click', () => {
  void superrare.auth.login();
});
```

For controlled environments (tests, non-browser hosts), `popup.open`, `popup.messageEvents` and `popup.visibilityEvents` let you supply the window opener, the `message`-event source the login listens on, and the page-visibility source it claims on:

```ts
createSuperRareClient({
  popup: {
    open: (url, target, features) => window.open(url, target, features),
    messageEvents: {
      // Deliver every `message` event as { origin, data, source }; return the
      // unsubscribe function. Hosted login verifies origin, intent, and state.
      subscribe: (listener) => {
        const handler = (event: MessageEvent) => {
          listener({ origin: event.origin, data: event.data, source: event.source });
        };
        window.addEventListener('message', handler);
        return () => window.removeEventListener('message', handler);
      },
    },
  },
});
```

Both default to the browser's own `window.open` and `window.addEventListener('message', ...)`.

Under the hood the hosted page reports the auth callback to the opener with a `postMessage`; the SDK only accepts messages from the Connect origin, verifies `state` and `intentId` against the login it started (so it works with `sessionStorage: false` too), and then exchanges the one-time code server-side with the login's PKCE verifier, which it holds in memory — the wallet address comes from the exchanged session, never from the message. A login that completes after `auth.logout()` ran on the same client resolves `cancelled` instead of resurrecting the session.

### Browser-Verified Login (Opt-In)

Pass `authDelivery: 'browser'` to `auth.login()` and, when used, `auth.prepareLogin()`. This remains permissionless: there is no domain registration, allowlist, client secret, or required migration. Omitting the option retains existing popup/embed/redirect delivery, claim recovery, and the hosted unverified-origin notice.

In browser mode the hosted login waits for a live handshake with its actual parent iframe or popup opener before showing login UI. The SDK answers only challenges from the exact hosted window, Connect origin, and pending intent. It accepts a callback only after answering that watcher's challenge, then verifies intent/state and exchanges the one-time code with the original S256 PKCE verifier. The hosted page reports success and closes its popup only after the SDK acknowledges a committed session. A confirmed origin identifies the live requester, not an approved or trustworthy merchant.

**Popup example** (create a `#sign-in` button and `#connect-status` element):

```ts
import { createSuperRareClient } from '@rareprotocol/connect';

const browserLogin = createSuperRareClient({ display: 'popup' });
const signIn = document.querySelector('#sign-in');
const loginStatus = document.querySelector('#connect-status');
if (signIn === null || loginStatus === null) throw new Error('Missing login elements.');

signIn.addEventListener('click', async () => {
  try {
    const result = await browserLogin.auth.login({ authDelivery: 'browser' });
    loginStatus.textContent = result.status;
  } catch (error) {
    loginStatus.textContent = error instanceof Error ? error.message : 'Restart login from this site.';
  }
});

// Optional: removes intent creation from the click path, but not the handshake.
// The click handler remains available if preparation fails.
void browserLogin.auth.prepareLogin({ authDelivery: 'browser' }).catch(() => {
  loginStatus.textContent = 'Login preparation failed. Select sign in to retry.';
});
```

**Embedded example:** use the `superrare` client and real `iframe.contentWindow` adapter from [Embedded Hosted Login And Checkout](#embedded-hosted-login-and-checkout), including its popup-only `onUnavailable` guidance. Replace its sign-in handler with:

```ts
import { ConnectBrowserLoginError } from '@rareprotocol/connect';

document.querySelector('#sign-in')?.addEventListener('click', async () => {
  try {
    const result = await superrare.auth.login({ authDelivery: 'browser' });
    status.textContent = result.status;
  } catch (error) {
    status.textContent = error instanceof ConnectEmbedUnavailableError
      ? 'Embedded login is unavailable. Restart explicitly in a fresh browser-delivered popup.'
      : error instanceof ConnectBrowserLoginError
        ? `Browser handshake or delivery failed (${error.reason ?? error.code}). Restart from this site.`
        : 'Login failed. Restart from this site.';
  }
});
```

Rollout and browser limitations:

- Deploy browser-delivery support in **both Rare API and hosted Connect before opting clients in**. Creation must echo `data.authDelivery: 'browser'`; an older API that strips the option is rejected before hosted navigation. An incompatible hosted app cannot complete the handshake; it must not be treated as legacy success.
- The SDK derives `initiatingOrigin` from actual `window.location.origin`. An explicitly supplied parameter or client option must match exactly. HTTPS or HTTP loopback and Web Crypto are required; setting an origin option on a non-browser host cannot manufacture verification.
- Only `display: 'popup'` and `display: 'embed'` support this option. Redirect login/prepare calls reject with guidance before intent creation. Browser mode never redirects as a fallback.
- Custom popup adapters must return the actual `window.open` result with callable `postMessage`; embed `messageSource` must be the actual iframe's `contentWindow` with callable `postMessage`. Message-event adapters must preserve `event.source`, not just origin/data. Legacy adapters do not gain a mandatory method. Unsupported browser-mode adapters fail immediately after opening, before intent creation or consuming a prepared intent.
- The SDK replies to `superrare-connect:request-origin-challenge` with `superrare-connect:request-origin-response`, echoing the exact intent ID and nonempty nonce (at most 128 characters) to the Connect origin, never `'*'`. Confirmation is scoped to one active login watcher and is not reusable for another login.
- Browser callbacks include a nonempty `deliveryNonce` of at most 128 characters. After committing the session, before the best-effort profile lookup, the SDK posts `{ type: 'superrare-connect:auth-delivery-result', intentId, deliveryNonce, status: 'authenticated' }` to the captured hosted window at the exact Connect origin. Exchange or commit failure sends `status: 'failed'` instead. Results contain no code or credentials. Hosted Connect owns successful popup closure; the SDK does not close an authenticated browser popup.
- `ConnectBrowserLoginError` is exported for inspectable failures. A matching callback before this watcher's handshake rejects promptly with `code: 'browser_handshake_required'`; a failed challenge response uses `code: 'browser_handshake_failed'`. A captured hosted window can report `superrare-connect:browser-login-failed` for the active intent without a confirmed handshake. It rejects promptly with `code: 'browser_login_failed'` and `reason: 'requester-unavailable'`, `'handshake-timeout'`, or `'delivery-failed'`. Foreign source, origin, or intent messages are ignored.
- There are **no claim requests** on visibility changes, popup closure, embedded completed status, or any other browser-mode path. A lost callback cannot be recovered by claiming, even after hosted login succeeded. After observing a closed popup, the SDK allows one additional poll interval of 2 seconds for a queued callback, then returns `cancelled`. A missing handshake/callback otherwise expires at the intent deadline. Embedded status still reconciles cancellation/expiry/failure against the API, but a completed status alone cannot authenticate.
- Safari suspension, lost opener references, browser policies, provider UI, partitioned-cookie restrictions, and unavailable messaging can prevent completion. `prepareLogin` can save a creation round trip, but even prepared browser popups open blank and install their watcher before hosted navigation; it does not restore legacy Safari claim recovery or guarantee background-page execution. Keep the initiating page alive and restart explicitly with a fresh browser-mode intent after failure. Never retry by silently removing `authDelivery`.
- Prepared intents are reusable only with matching return path, actual origin, delivery mode, and session generation. `PendingConnectAuth` retains the exact opt-in mode. `ConnectIntentCreation` and `ConnectIntent` expose optional string delivery metadata, including unknown future values for legacy callers. Only an exact `'browser'` creation echo authorizes browser opt-in. Callback pending verification reports `auth_delivery_mismatch` for cross-mode records, including a browser record presented to a legacy redirect callback handler.


## Session And User

```ts
const session = superrare.auth.getSession();
const remoteSession = await superrare.auth.getRemoteSession();
const user = await superrare.user.me();

const unsubscribe = superrare.auth.onChange((nextSession) => {
  // Update app state.
});

await superrare.auth.logout();
unsubscribe();
```

`getSession()` is a synchronous, cached local snapshot for UI state. It is not
server verification and may contain an expired access token. Login results and
session-change callbacks contain access-session identity only, never refresh
credentials.

### Authenticated Calls To Your Backend

Ask the SDK for an access token immediately before an authenticated request:

```ts
const token = await superrare.auth.getAccessToken();
const response = await fetch('/api/game/score', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ score }),
});
```

Your backend verifies the token with Rare API's `GET /v1/connect/session` and
uses the returned identity. A browser-supplied score still needs game-specific
validation; authentication alone does not authorize transfers.

`getAccessToken()`, `auth.getRemoteSession()`, `auth.me()`, and `user.me()`
automatically renew access when it expires or has at most 60 seconds remaining.
Renewal happens on demand, not through background timers. Access lasts up to
one hour; the refresh session has a fixed 30-day maximum from login. Callers do
not manually manage refresh credentials. `getAccessToken()` and `me()` throw
`ConnectSessionRequiredError` when there is no usable local session.

Deploy the refresh-capable Rare API before upgrading this SDK: login exchange
must return both access and refresh credentials, and refresh/logout endpoints
must be available. Access-only exchange responses are rejected.

The SDK persists credentials in browser local storage by default, restoring
them across page loads. `sessionStorage: false` or blocked storage uses memory
only; a page reload then requires login again. Storage is scoped to the app
origin and Rare API environment. The production API uses
`superrare.connect.session`; other API origins append `:` plus the
URL-encoded API origin. `sessionStorageKey` replaces the base key. Old
access-only storage records cannot renew and require a new login.

Clients sharing the same storage object and key coordinate one renewal.
Browsers with Web Locks also coordinate across tabs and re-read credentials
inside the lock. Without Web Locks, separate tabs can race a single-use refresh
credential, so an affected tab may need to sign in again.

A refresh HTTP 401 clears the matching local session. Network errors and HTTP
503 propagate without treating an outage as logout. Refresh requests are not
automatically replayed: a lost response may have consumed the credential.

`await auth.logout()` revokes the current refresh session and all its access
tokens on Rare API. Local identity disappears immediately; persisted deletion
may wait for an in-flight renewal or browser lock so logout can revoke the
replacement credential. Revocation failures are reported to the caller.
`auth.clearSession()` only clears local state and does not revoke server
credentials. Neither method signs out the separate hosted Connect login cookie.

Refresh credentials are private SDK state and are sent only to Rare API, never
to your game backend. Browser persistence remains accessible to JavaScript:
protect the app against XSS and never log stored credentials or put them in URLs.
Use HTTPS outside local development.

## Options

```ts
const superrare = createSuperRareClient({
  apiUrl: 'https://api.superrare.com',
  connectUrl: 'https://connect.superrare.com',
  sessionStorage: false,
});
```

Use `connectUrl` to force hosted intent URLs to a matching Connect deployment in staging or local environments. It must be `https:`, or `http:` only for a loopback host (`localhost`, `127.0.0.1`, `[::1]`) — a plaintext hosted page on any other host is rejected, since its origin would become the one the SDK trusts for the auth callback. Use `sessionStorage: false` for tests or controlled apps that do not want SDK-managed browser storage. Custom `popup`, `sessionStorage`, `fetch`, and `createState` implementations are supported for tests and custom integrations. Every login, popup or redirect, also needs Web Crypto (`crypto.subtle`, a secure context) for its PKCE verifier, even with a custom `createState`.

## Testing on Sepolia

Production (`connect.superrare.com`) executes both Ethereum mainnet and the **Sepolia** testnet. To test an integration on Sepolia, keep the default client and pass the Sepolia chain id (`11155111`) on the action target:

```ts
const superrare = createSuperRareClient();

await superrare.actions.buy({
  target: {
    kind: 'erc721-direct-listing',
    chainId: 11155111, // Sepolia — the hosted window is pinned to this chain
    contract: '0x…',
    tokenId: '…',
  },
  expected: { currency: 'ETH', price: '…' }, // raw base units (wei)
});
```

The hosted window runs on whichever chain the action names, and login signs on that chain. You need a testnet asset the buyer can actually purchase (a live Sepolia listing whose seller still owns the token) and a buyer wallet funded with Sepolia ETH. Moving to mainnet only changes the `chainId` and the target; the client stays the same.

Card payments on Sepolia (Coinflow sandbox) are tested against the shared dev environment instead:

```ts
const superrare = createSuperRareClient({
  apiUrl: 'https://rare-api-dev-mainnet.superrare.co',
  connectUrl: 'https://connect-dev-mainnet.superrare.co',
});
```

## Hosted Windows

By default, every hosted flow — checkout, buy, sell, bid, mint, settle, transfer, offers, and login — opens in a small centered window, the way wallet and social sign-in flows behave, so your page keeps its state while the buyer pays. `popup` shapes that window and `onIntentSettled` reports how the flow ended:

```ts
const superrare = createSuperRareClient({
  popup: { width: 480, height: 720 },
  onIntentSettled: (intent) => {
    // Fires with the terminal status when the flow finishes (the SDK closes
    // the window), with `status: 'expired'` when the server reports the
    // intent expired (the window is left open), or with the latest known
    // state if the buyer closes the window early or the fallback deadline
    // lapses — those two can be non-terminal, so check `intent.status`.
    refreshArtwork(intent);
  },
});
```

Call `actions.buy()` (or any other action) directly from the click handler: the window opens synchronously inside the user gesture, so browsers allow it. When the window cannot be opened, the call rejects with `ConnectPopupBlockedError` before any intent is created — there is no same-page fallback.

## Full-Page Redirect

Set `display: 'redirect'` to navigate the page to SuperRare Connect instead of opening a window or an iframe. Connect sends the user back to `returnPath` on your origin once the action completes. When it is cancelled, fails, expires, or is still processing, the user comes back with the browser Back button instead, so also read the result on the page that started the redirect, including on `pageshow` (a back/forward-cache restore does not run your mount code again). Popup stays the default, and nothing changes for clients that do not set `display`.

```ts
const superrare = createSuperRareClient({ display: 'redirect' });

await superrare.actions.buy({
  target: { kind: 'erc721-direct-listing', chainId: 1, contract: '0x…', tokenId: '1' },
  expected: { currency: 'ETH', price: '1000000000000000' },
  returnPath: '/buy/complete',
});
```

The SDK remembers the intent it redirected to in the tab's `sessionStorage`, so two tabs redirecting at once do not overwrite each other. That holds even when you pass a custom `sessionStorage`: it only backs redirect records on hosts with no `sessionStorage` of their own. On the return page, read it back:

```ts
const intent = await superrare.intents.getRedirectResult();
if (intent !== undefined) {
  const outcome = resolveConnectIntentOutcome(intent);
}
```

- `getRedirectResult()` reads the intent fresh from Rare API and returns `undefined` when this tab started no redirect. It forgets the intent once it is final, so a later call returns `undefined`. It also forgets it when Rare API answers `404`.
- It keeps an intent that is not final yet (`pending`, `requires_user`, or `processing`, so check `intent.status`), and a transient Rare API error rejects and keeps it too, so the page can check again until the intent's `expiresAt`.
- After `expiresAt`, Rare API answers `410` for every intent but a transfer, completed or still settling, so `getRedirectResult()` rejects with `SuperRareConnectApiError` (`status` 410) and forgets the intent. A `410` means the outcome can no longer be read, not that the action failed: confirm a card purchase on your server.
- With `sessionStorage: false` nothing is remembered: keep the `intentId` that the action returns, or record it in `beforeOpen`.
- `actions.transfer`'s `beforeOpen` runs before the page navigates. If it throws, the page stays put and the call rejects with that error.

### Redirect login

`auth.login()` resolves `{ status: 'redirected' }` and navigates to the hosted login; a second call while it starts joins it. Connect returns to `returnPath` with `intentId`, `state`, and a one-time `code` in the query. Exchange them on that page:

```ts
const result = await superrare.auth.handleRedirectCallback();
// Drop the one-time callback parameters and keep the rest of your URL.
const url = new URL(location.href);
for (const key of ['intentId', 'state', 'code']) url.searchParams.delete(key);
history.replaceState(null, '', url);
if (result.status === 'authenticated') {
  result.session.address; // the authenticated wallet
}
```

- `handleRedirectCallback()` reads `window.location.search` by default, or the `URLSearchParams` you pass.
- The login is bound to a PKCE verifier (S256) that the SDK keeps in the tab's `sessionStorage` and never puts in a URL, so, against a Rare API that enforces PKCE, the callback values cannot be exchanged or reclaimed without it. Login therefore needs a secure context (HTTPS or `localhost`) with Web Crypto, and throws before creating an intent without one.
- It checks `intentId` and `state` against the login this tab started, so it needs SDK storage. Without storage, `auth.login()` throws before creating an intent. The user has to come back in the tab that started the login.
- It resolves `cancelled` when, while the code is being exchanged, a logout on this client lands, a newer login on this client navigates away, or another tab or client stores a session. A newer login that fails before navigating leaves the callback alone; one that navigates after the session is stored leaves it in place.
- `auth.logout()` or `auth.clearSession()` before the callback is handled invalidates the pending login, even with no session: the callback then throws `ConnectAuthPendingError` (`missing_pending_auth`). The pending action redirect survives both, since an action does not need a session.
- Calls with the same `intentId`, `state`, and `code` on one client while the first is running (for example from a React StrictMode effect) share its result. Nothing is kept once it settles. After a success, or once Rare API refuses the code for good (`400`, `401`, `404`, `410`), a new call throws `missing_pending_auth`. After a network or server error the same URL can retry.
- Malformed callback parameters throw `ConnectAuthCallbackError`. A callback that does not match the pending login throws `ConnectAuthPendingError`.
- `auth.prepareLogin()` still works: the redirect uses the prepared intent.

The `popup` and `onIntentSettled` options do not apply in redirect mode. `game.connect()` is API-only in every display, so it never navigates the page. On hosts without `window.location`, pass `navigation: { assign }`; without either, redirect calls throw before creating an intent.

## Return Path Safety

Public flow parameters use `returnPath`, not `returnUrl`.

Valid values are same-origin relative paths:

```ts
returnPath: '/thanks'
returnPath: '/checkout/complete?listing=123'
```

Rejected values include absolute URLs, protocol-relative URLs, backslashes, encoded slash or backslash bypasses, control characters, empty strings, and paths without a leading slash.

```ts
import { normalizeReturnPath } from '@rareprotocol/connect';

const result = normalizeReturnPath('/account');
```

## Errors

The SDK throws typed errors for branchable public failures:

- `ConnectReturnPathError` for invalid `returnPath`.
- `ConnectActionValidationError` for action parameters the SDK rejects before creating an intent, with `code` `invalid_amount`, `invalid_address`, `invalid_min_received`, or `invalid_max_slippage_bps`.
- `ConnectPopupBlockedError` when the hosted window could not be opened (popup blocked, or the call ran outside a user gesture).
- `ConnectAuthCallbackError` when a redirect login callback has missing, duplicate, or malformed `intentId`, `state`, or `code`.
- `ConnectAuthPendingError` when the login callback's `intentId` or `state` does not match the login that was started.
- `ConnectSessionRequiredError` when a local session is required but missing.
- `SuperRareConnectApiError` for Rare API non-2xx responses, with `status` and `path`.

## Examples

- `examples/vanilla` shows direct browser usage.
- `examples/react` shows a React bundler app with login, session display, logout, Sepolia for-sale artwork discovery through `@rareprotocol/rare-cli`, buy intent creation, and intent polling.

## Development

```sh
pnpm install
pnpm test
pnpm build
```

Package outputs:

- `dist/index.js` for ESM bundlers.
- `dist/index.cjs` for CommonJS consumers.
- `dist/superrare-connect.global.js` for direct browser script usage.
- `dist/index.d.ts` for TypeScript declarations.

### Publishing A Stable Release

From the merged release commit, run:

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm build
npm pack
npm publish ./rareprotocol-connect-0.12.0.tgz --access public --tag latest --dry-run
npm publish ./rareprotocol-connect-0.12.0.tgz --access public --tag latest
```

Only the final command publishes to npm and updates `latest`. Creating or merging a GitHub release PR, or creating a GitHub release, does not publish the package to npm. Publishing requires npm credentials authorized for `@rareprotocol/connect` and any required two-factor authentication.
