import { z } from 'zod';
import type { ConnectAuthCallbackParams } from './callback-core.js';
import { normalizeReturnPath, type ReturnPathNormalizationResult } from './return-path-core.js';

/**
 * Payment hints for the hosted checkout.
 *
 * Set `method: 'wallet'` to keep the checkout wallet-only: the hosted page
 * never offers card payment and Rare API refuses card preparation for the
 * intent. This is REQUIRED when the sale settles on a custom contract whose
 * mint or transfer logic depends on the receiving wallet (for example a mint
 * that binds a pre-registered artwork to the collector's address): card
 * settlement executes through a SuperRare buy-proxy that receives the asset
 * itself and re-transfers it, so the on-chain receiver is the proxy, not the
 * buyer, and such sales revert only after the card was charged.
 *
 * Set `method: 'card'` to pre-select card checkout. Omit to let the hosted
 * checkout offer every supported method.
 */
export type ConnectIntentPayment = {
  method?: 'card' | 'wallet';
};

export type ConnectPkceChallenge = {
  codeChallenge: string;
  codeChallengeMethod: 'S256';
};

export type CreateConnectLoginIntentRequest = {
  action: ConnectActionInput;
  initiatingOrigin?: string;
  payment?: ConnectIntentPayment;
  pkce?: ConnectPkceChallenge;
  returnPath: string;
  state: string;
};

export type CreateConnectIntentRequest = CreateConnectLoginIntentRequest;

export type ConnectChainId = number;

export type ConnectEthereumAddress = string;

export type ConnectExpectedPriceTerms = {
  currency: string;
  price: string;
};

export type ConnectExpectedUnitPriceTerms = {
  currency: string;
  unitPrice: string;
};

export type ConnectBidTerms = {
  currency: string;
  amount: string;
};

export type ConnectPurchaseTerms = {
  quantity: string;
  currency?: string;
  unitPrice?: string;
};

export type ConnectOfferTerms = {
  currency: string;
  amount: string;
};

export type ConnectBatchOfferCreateTerms = {
  currency: string;
  amount: string;
  expiresAt: string;
};

export type ConnectExpectedOfferTerms = {
  currency: string;
  amount: string;
};

export type ConnectCancelOfferTerms = {
  currency: string;
};

export type ConnectErc721DirectListingTarget = {
  kind: 'erc721-direct-listing';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
  tokenId: string;
  target?: ConnectEthereumAddress;
};

export type ConnectErc721BatchListingTarget = {
  kind: 'erc721-batch-listing';
  chainId: ConnectChainId;
  creator: ConnectEthereumAddress;
  root: string;
  contract: ConnectEthereumAddress;
  tokenId: string;
};

export type ConnectErc1155ListingTarget = {
  kind: 'erc1155-listing';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
  seller: ConnectEthereumAddress;
  tokenId: string;
  quantity: string;
};

export type ConnectErc721ReserveAuctionTarget = {
  kind: 'erc721-reserve-auction';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
  tokenId: string;
};

export type ConnectErc721BatchReserveAuctionTarget = {
  kind: 'erc721-batch-reserve-auction';
  chainId: ConnectChainId;
  creator: ConnectEthereumAddress;
  root: string;
  contract: ConnectEthereumAddress;
  tokenId: string;
};

export type ConnectErc721ScheduledAuctionTarget = {
  kind: 'erc721-scheduled-auction';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
  tokenId: string;
};

export type ConnectErc721ReleaseTarget = {
  kind: 'erc721-release';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
};

export type ConnectErc1155ReleaseTarget = {
  kind: 'erc1155-release';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
  tokenId: string;
};

export type ConnectErc721OfferTarget = {
  kind: 'erc721-offer';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
  tokenId: string;
};

export type ConnectErc721BatchOfferCreateTarget = {
  kind: 'erc721-batch-offer';
  chainId: ConnectChainId;
  tokens: Array<{
    contract: ConnectEthereumAddress;
    tokenId: string;
  }>;
};

export type ConnectErc721BatchOfferTarget = {
  kind: 'erc721-batch-offer';
  chainId: ConnectChainId;
  creator: ConnectEthereumAddress;
  root: string;
};

export type ConnectErc721BatchOfferAcceptTarget = {
  kind: 'erc721-batch-offer';
  chainId: ConnectChainId;
  creator: ConnectEthereumAddress;
  root: string;
  contract: ConnectEthereumAddress;
  tokenId: string;
};

export type ConnectErc1155CheckoutReleaseItem = {
  kind: 'release';
  contract: ConnectEthereumAddress;
  tokenId: string;
  quantity: string;
  expected?: ConnectExpectedUnitPriceTerms;
};

export type ConnectErc1155CheckoutListingItem = {
  kind: 'listing';
  contract: ConnectEthereumAddress;
  seller: ConnectEthereumAddress;
  tokenId: string;
  quantity: string;
  expected: ConnectExpectedUnitPriceTerms;
};

export type ConnectErc1155CheckoutTarget = {
  kind: 'erc1155-checkout';
  chainId: ConnectChainId;
  items: Array<ConnectErc1155CheckoutReleaseItem | ConnectErc1155CheckoutListingItem>;
};

export type ConnectCartCheckoutItem = {
  listingDigest: string;
  quantity: string;
};

export type ConnectCartCheckoutTarget = {
  kind: 'cart';
  chainId: ConnectChainId;
  items: ConnectCartCheckoutItem[];
};

const leaseValue = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);

export const domainCheckoutTargetSchema = z.object({
  kind: z.literal('domain'),
  chainId: z.literal(11155111),
  operation: z.enum(['register', 'renew']),
  label: z.string().regex(/^(?!xn--)[a-z0-9][a-z0-9-]{1,47}[a-z0-9]$/),
  terms: z.number().int().min(1).max(3),
  recipient: z.string().regex(/^0x(?!0{40}$)[a-fA-F0-9]{40}$/),
  generation: leaseValue,
  expiry: leaseValue,
  expectedPaymentAmount: z.string().regex(/^[1-9][0-9]{0,77}$/),
});

export type ConnectDomainCheckoutTarget = z.infer<typeof domainCheckoutTargetSchema>;
export type ConnectCheckoutTarget = ConnectErc1155CheckoutTarget | ConnectCartCheckoutTarget | ConnectDomainCheckoutTarget;

export type ConnectLiquidEditionTarget = {
  kind: 'liquid-edition';
  chainId: ConnectChainId;
  contract: ConnectEthereumAddress;
};

export type ConnectLiquidEditionCurrency = 'ETH' | 'RARE' | 'USDC';

export type ConnectLiquidEditionSpendTerms = {
  currency: ConnectLiquidEditionCurrency;
  amount: string;
};

export type ConnectLiquidEditionSellTerms = {
  amount: string;
};

export type ConnectLiquidEditionReceiveTerms = {
  currency: ConnectLiquidEditionCurrency;
};

export type ConnectTransferChainId = 1 | 8453 | 11155111 | 84532;

export type ConnectTransferCurrency = 'ETH' | 'USDC';

export type ConnectWalletTarget = {
  kind: 'wallet';
  chainId: ConnectTransferChainId;
  address: ConnectEthereumAddress;
};

export type ConnectTransferTerms = {
  currency: ConnectTransferCurrency;
  amount: string;
};

export type ConnectBuyTarget =
  | ConnectErc721DirectListingTarget
  | ConnectErc721BatchListingTarget
  | ConnectErc1155ListingTarget
  | ConnectLiquidEditionTarget;

export type ConnectBidTarget =
  | ConnectErc721ReserveAuctionTarget
  | ConnectErc721BatchReserveAuctionTarget
  | ConnectErc721ScheduledAuctionTarget;

export type ConnectMintTarget =
  | ConnectErc721ReleaseTarget
  | ConnectErc1155ReleaseTarget;

export type ConnectMakeOfferTarget =
  | ConnectErc721OfferTarget
  | ConnectErc721BatchOfferCreateTarget;

export type ConnectAcceptOfferTarget =
  | ConnectErc721OfferTarget
  | ConnectErc721BatchOfferAcceptTarget;

export type ConnectCancelOfferTarget =
  | ConnectErc721OfferTarget
  | ConnectErc721BatchOfferTarget;

export type ConnectActionInput =
  | { type: 'login' }
  | {
    type: 'buy';
    target: ConnectErc721DirectListingTarget | ConnectErc721BatchListingTarget;
    expected: ConnectExpectedPriceTerms;
  }
  | {
    type: 'buy';
    target: ConnectErc1155ListingTarget;
    expected: ConnectExpectedUnitPriceTerms;
  }
  | {
    type: 'buy';
    target: ConnectLiquidEditionTarget;
    spend: ConnectLiquidEditionSpendTerms;
    minReceived?: string;
    maxSlippageBps?: number;
  }
  | {
    type: 'sell';
    target: ConnectLiquidEditionTarget;
    sell: ConnectLiquidEditionSellTerms;
    receive: ConnectLiquidEditionReceiveTerms;
    minReceived?: string;
    maxSlippageBps?: number;
  }
  | {
    type: 'bid';
    target: ConnectBidTarget;
    bid: ConnectBidTerms;
  }
  | {
    type: 'settle';
    target: ConnectErc721ReserveAuctionTarget;
  }
  | {
    type: 'mint';
    target: ConnectMintTarget;
    purchase: ConnectPurchaseTerms;
  }
  | {
    type: 'offer';
    target: ConnectErc721OfferTarget;
    offer: ConnectOfferTerms;
  }
  | {
    type: 'offer';
    target: ConnectErc721BatchOfferCreateTarget;
    offer: ConnectBatchOfferCreateTerms;
  }
  | {
    type: 'offer-accept';
    target: ConnectErc721OfferTarget | ConnectErc721BatchOfferAcceptTarget;
    expected: ConnectExpectedOfferTerms;
  }
  | {
    type: 'offer-cancel';
    target: ConnectErc721OfferTarget;
    offer: ConnectCancelOfferTerms;
  }
  | {
    type: 'offer-cancel';
    target: ConnectErc721BatchOfferTarget;
  }
  | {
    type: 'checkout';
    target: ConnectCheckoutTarget;
  }
  | {
    type: 'transfer';
    target: ConnectWalletTarget;
    transfer: ConnectTransferTerms;
  };

export type BuildConnectLoginIntentRequestInput = {
  codeChallenge: string;
  returnPath?: string;
  state: string;
  initiatingOrigin?: string;
};

export type BuildConnectLoginIntentRequestResult =
  | { ok: true; request: CreateConnectLoginIntentRequest }
  | Extract<ReturnPathNormalizationResult, { ok: false }>;

export const pendingConnectAuthSchema = z.object({
  intentId: z.string().min(1),
  state: z.string().min(1),
  expiresAt: z.string().min(1),
  codeVerifier: z.string().min(43),
});

/**
 * A login's own record of the intent it started, matched against the
 * callback the hosted page reports back. A popup login holds it in memory;
 * a redirect login keeps it in the tab's storage across the navigation.
 */
export type PendingConnectAuth = z.infer<typeof pendingConnectAuthSchema>;

export type ConnectAuthPendingVerificationError =
  | 'missing_pending_auth'
  | 'intent_mismatch'
  | 'state_mismatch';

/** What the auth exchange sends: the callback plus this login's own PKCE verifier. */
export type ConnectAuthExchangeParams = ConnectAuthCallbackParams & { codeVerifier: string };

export type ConnectAuthPendingVerificationResult =
  | { ok: true; exchangeParams: ConnectAuthExchangeParams }
  | { ok: false; error: ConnectAuthPendingVerificationError };

export function buildConnectLoginIntentRequest(
  input: BuildConnectLoginIntentRequestInput,
): BuildConnectLoginIntentRequestResult {
  const returnPathResult = normalizeReturnPath(input.returnPath);
  if (!returnPathResult.ok) {
    return { ok: false, error: returnPathResult.error };
  }

  return {
    ok: true,
    request: {
      action: { type: 'login' },
      pkce: { codeChallenge: input.codeChallenge, codeChallengeMethod: 'S256' },
      returnPath: returnPathResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
    },
  };
}

export function verifyConnectAuthCallbackAgainstPending(input: {
  pendingAuth: PendingConnectAuth | undefined;
  callbackParams: ConnectAuthCallbackParams;
}): ConnectAuthPendingVerificationResult {
  if (input.pendingAuth === undefined) {
    return { ok: false, error: 'missing_pending_auth' };
  }

  if (input.pendingAuth.intentId !== input.callbackParams.intentId) {
    return { ok: false, error: 'intent_mismatch' };
  }

  if (input.pendingAuth.state !== input.callbackParams.state) {
    return { ok: false, error: 'state_mismatch' };
  }

  return {
    ok: true,
    exchangeParams: {
      intentId: input.callbackParams.intentId,
      state: input.callbackParams.state,
      code: input.callbackParams.code,
      codeVerifier: input.pendingAuth.codeVerifier,
    },
  };
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

