import type {
  ConnectBidTarget,
  ConnectBidTerms,
  ConnectActionInput,
  ConnectAcceptOfferTarget,
  ConnectBatchOfferCreateTerms,
  ConnectBuyTarget,
  ConnectCancelOfferTerms,
  ConnectErc1155ListingTarget,
  ConnectErc721BatchOfferCreateTarget,
  ConnectErc721BatchOfferTarget,
  ConnectErc721ReserveAuctionTarget,
  ConnectErc721OfferTarget,
  ConnectEthereumAddress,
  ConnectExpectedOfferTerms,
  ConnectExpectedPriceTerms,
  ConnectExpectedUnitPriceTerms,
  ConnectMintTarget,
  ConnectOfferTerms,
  ConnectPurchaseTerms,
  ConnectIntentPayment,
  ConnectLiquidEditionReceiveTerms,
  ConnectLiquidEditionSellTerms,
  ConnectLiquidEditionSpendTerms,
  ConnectLiquidEditionTarget,
  ConnectTransferChainId,
  ConnectTransferCurrency,
  CreateConnectIntentRequest,
} from './auth-flow-core.js';
import type { ConnectIntentCreation } from './api.js';
import { normalizeReturnPath, type ReturnPathNormalizationResult } from './return-path-core.js';

type ActionParamsBase = {
  returnPath?: string;
  initiatingOrigin?: string;
  /**
   * Set `{ method: 'wallet' }` for sales that must never offer card payment —
   * required for custom settlement contracts that key on the receiving
   * wallet. See {@link ConnectIntentPayment}.
   */
  payment?: ConnectIntentPayment;
};

type LiquidEditionActionParamsBase = Omit<ActionParamsBase, 'payment'> & {
  payment?: { method?: 'wallet' };
  minReceived?: string;
  maxSlippageBps?: number;
};

type Erc721BuyActionParams = ActionParamsBase & {
  target: Exclude<ConnectBuyTarget, ConnectErc1155ListingTarget | ConnectLiquidEditionTarget>;
  expected: ConnectExpectedPriceTerms;
};

type Erc1155BuyActionParams = ActionParamsBase & {
  target: ConnectErc1155ListingTarget;
  expected: ConnectExpectedUnitPriceTerms;
};

type LiquidEditionBuyActionParams = LiquidEditionActionParamsBase & {
  target: ConnectLiquidEditionTarget;
  spend: ConnectLiquidEditionSpendTerms;
};

export type BuyActionParams = Erc721BuyActionParams | Erc1155BuyActionParams | LiquidEditionBuyActionParams;

export type SellActionParams = LiquidEditionActionParamsBase & {
  target: ConnectLiquidEditionTarget;
  sell: ConnectLiquidEditionSellTerms;
  receive: ConnectLiquidEditionReceiveTerms;
};

export type BidActionParams = ActionParamsBase & {
  target: ConnectBidTarget;
  bid: ConnectBidTerms;
};

export type SettleActionParams = ActionParamsBase & {
  target: ConnectErc721ReserveAuctionTarget;
};

export type MintActionParams = ActionParamsBase & {
  target: ConnectMintTarget;
  purchase: ConnectPurchaseTerms;
};

type Erc721MakeOfferActionParams = ActionParamsBase & {
  target: ConnectErc721OfferTarget;
  offer: ConnectOfferTerms;
};

type Erc721BatchMakeOfferActionParams = ActionParamsBase & {
  target: ConnectErc721BatchOfferCreateTarget;
  offer: ConnectBatchOfferCreateTerms;
};

export type MakeOfferActionParams = Erc721MakeOfferActionParams | Erc721BatchMakeOfferActionParams;

export type AcceptOfferActionParams = ActionParamsBase & {
  target: ConnectAcceptOfferTarget;
  expected: ConnectExpectedOfferTerms;
};

type Erc721CancelOfferActionParams = ActionParamsBase & {
  target: ConnectErc721OfferTarget;
  offer: ConnectCancelOfferTerms;
};

type Erc721BatchCancelOfferActionParams = ActionParamsBase & {
  target: ConnectErc721BatchOfferTarget;
};

export type CancelOfferActionParams = Erc721CancelOfferActionParams | Erc721BatchCancelOfferActionParams;

export type TransferActionParams = Omit<ActionParamsBase, 'payment'> & {
  chainId: ConnectTransferChainId;
  to: ConnectEthereumAddress;
  currency: ConnectTransferCurrency;
  amount: string;
  beforeOpen?: (intent: ConnectIntentCreation) => Promise<void> | void;
};

export type BuildConnectBuyIntentRequestInput = BuyActionParams & {
  state: string;
};

export type BuildConnectSellIntentRequestInput = SellActionParams & {
  state: string;
};

export type BuildConnectBidIntentRequestInput = BidActionParams & {
  state: string;
};

export type BuildConnectSettleIntentRequestInput = SettleActionParams & {
  state: string;
};

export type BuildConnectMintIntentRequestInput = MintActionParams & {
  state: string;
};

export type BuildConnectMakeOfferIntentRequestInput = MakeOfferActionParams & {
  state: string;
};

export type BuildConnectAcceptOfferIntentRequestInput = AcceptOfferActionParams & {
  state: string;
};

export type BuildConnectCancelOfferIntentRequestInput = CancelOfferActionParams & {
  state: string;
};

export type BuildConnectTransferIntentRequestInput = TransferActionParams & {
  state: string;
};

export type ConnectActionValidationErrorCode =
  | 'invalid_amount'
  | 'invalid_address'
  | 'invalid_min_received'
  | 'invalid_max_slippage_bps'
  | 'invalid_chain_id'
  | 'invalid_cart_items'
  | 'invalid_domain_checkout'
  | 'invalid_listing_digest'
  | 'invalid_quantity';

export type BuildConnectActionIntentRequestResult =
  | { ok: true; request: CreateConnectIntentRequest }
  | Extract<ReturnPathNormalizationResult, { ok: false }>
  | { ok: false; error: ConnectActionValidationErrorCode; message?: string };

type ConnectActionBuildResult<Action extends ConnectActionInput> =
  | { ok: true; action: Action }
  | { ok: false; error: ConnectActionValidationErrorCode };

const baseUnitAmountPattern = /^[1-9]\d*$/;
const ethereumAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const zeroAddressPattern = /^0x0{40}$/;
const minimumSlippageBps = 1;
const maximumSlippageBps = 500;

export function buildConnectBuyIntentRequest(
  input: BuildConnectBuyIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  const actionResult = buildConnectBuyAction(input);
  if (!actionResult.ok) return actionResult;

  return {
    ok: true,
    request: {
      action: actionResult.action,
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

function buildConnectBuyAction(
  input: BuildConnectBuyIntentRequestInput,
): ConnectActionBuildResult<Extract<ConnectActionInput, { type: 'buy' }>> {
  if (isLiquidEditionBuyIntentRequestInput(input)) {
    const termsResult = validateLiquidEditionTradeTerms({
      amount: input.spend.amount,
      minReceived: input.minReceived,
      maxSlippageBps: input.maxSlippageBps,
    });
    if (!termsResult.ok) return termsResult;

    return {
      ok: true,
      action: {
        type: 'buy',
        target: input.target,
        spend: input.spend,
        ...buildLiquidEditionTradeLimits(input),
      },
    };
  }

  if (isErc1155BuyIntentRequestInput(input)) {
    return {
      ok: true,
      action: {
        type: 'buy',
        target: input.target,
        expected: input.expected,
      },
    };
  }

  return {
    ok: true,
    action: {
      type: 'buy',
      target: input.target,
      expected: input.expected,
    },
  };
}

function isLiquidEditionBuyIntentRequestInput(
  input: BuildConnectBuyIntentRequestInput,
): input is LiquidEditionBuyActionParams & { state: string } {
  return input.target.kind === 'liquid-edition';
}

function isErc1155BuyIntentRequestInput(
  input: BuildConnectBuyIntentRequestInput,
): input is Erc1155BuyActionParams & { state: string } {
  return input.target.kind === 'erc1155-listing';
}

export function buildConnectSellIntentRequest(
  input: BuildConnectSellIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  const termsResult = validateLiquidEditionTradeTerms({
    amount: input.sell.amount,
    minReceived: input.minReceived,
    maxSlippageBps: input.maxSlippageBps,
  });
  if (!termsResult.ok) return termsResult;

  return {
    ok: true,
    request: {
      action: {
        type: 'sell',
        target: input.target,
        sell: input.sell,
        receive: input.receive,
        ...buildLiquidEditionTradeLimits(input),
      },
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

function validateLiquidEditionTradeTerms(input: {
  amount: string;
  minReceived: string | undefined;
  maxSlippageBps: number | undefined;
}): { ok: true } | { ok: false; error: ConnectActionValidationErrorCode } {
  if (!baseUnitAmountPattern.test(input.amount)) {
    return { ok: false, error: 'invalid_amount' };
  }

  if (input.minReceived !== undefined && !baseUnitAmountPattern.test(input.minReceived)) {
    return { ok: false, error: 'invalid_min_received' };
  }

  if (input.maxSlippageBps !== undefined && !isSupportedSlippageBps(input.maxSlippageBps)) {
    return { ok: false, error: 'invalid_max_slippage_bps' };
  }

  return { ok: true };
}

function isSupportedSlippageBps(value: number): boolean {
  return Number.isInteger(value) && value >= minimumSlippageBps && value <= maximumSlippageBps;
}

function buildLiquidEditionTradeLimits(input: {
  minReceived?: string;
  maxSlippageBps?: number;
}): { minReceived?: string; maxSlippageBps?: number } {
  return {
    ...(input.minReceived === undefined ? {} : { minReceived: input.minReceived }),
    ...(input.maxSlippageBps === undefined ? {} : { maxSlippageBps: input.maxSlippageBps }),
  };
}

export function buildConnectBidIntentRequest(
  input: BuildConnectBidIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  return {
    ok: true,
    request: {
      action: {
        type: 'bid',
        target: input.target,
        bid: input.bid,
      },
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

export function buildConnectSettleIntentRequest(
  input: BuildConnectSettleIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  return {
    ok: true,
    request: {
      action: {
        type: 'settle',
        target: input.target,
      },
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

export function buildConnectMintIntentRequest(
  input: BuildConnectMintIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  return {
    ok: true,
    request: {
      action: {
        type: 'mint',
        target: input.target,
        purchase: input.purchase,
      },
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

export function buildConnectMakeOfferIntentRequest(
  input: BuildConnectMakeOfferIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  return {
    ok: true,
    request: {
      action: buildConnectMakeOfferAction(input),
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

function buildConnectMakeOfferAction(
  input: BuildConnectMakeOfferIntentRequestInput,
): Extract<ConnectActionInput, { type: 'offer' }> {
  if (isErc721BatchMakeOfferIntentRequestInput(input)) {
    return {
      type: 'offer',
      target: input.target,
      offer: input.offer,
    };
  }

  return {
    type: 'offer',
    target: input.target,
    offer: input.offer,
  };
}

function isErc721BatchMakeOfferIntentRequestInput(
  input: BuildConnectMakeOfferIntentRequestInput,
): input is Erc721BatchMakeOfferActionParams & { state: string } {
  return input.target.kind === 'erc721-batch-offer';
}

export function buildConnectAcceptOfferIntentRequest(
  input: BuildConnectAcceptOfferIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  return {
    ok: true,
    request: {
      action: {
        type: 'offer-accept',
        target: input.target,
        expected: input.expected,
      },
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

export function buildConnectCancelOfferIntentRequest(
  input: BuildConnectCancelOfferIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  return {
    ok: true,
    request: {
      action: buildConnectCancelOfferAction(input),
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
      ...(input.payment === undefined ? {} : { payment: input.payment }),
    },
  };
}

function buildConnectCancelOfferAction(
  input: BuildConnectCancelOfferIntentRequestInput,
): Extract<ConnectActionInput, { type: 'offer-cancel' }> {
  if (isErc721BatchCancelOfferIntentRequestInput(input)) {
    return {
      type: 'offer-cancel',
      target: input.target,
    };
  }

  return {
    type: 'offer-cancel',
    target: input.target,
    offer: input.offer,
  };
}

function isErc721BatchCancelOfferIntentRequestInput(
  input: BuildConnectCancelOfferIntentRequestInput,
): input is Erc721BatchCancelOfferActionParams & { state: string } {
  return input.target.kind === 'erc721-batch-offer';
}

export function buildConnectTransferIntentRequest(
  input: BuildConnectTransferIntentRequestInput,
): BuildConnectActionIntentRequestResult {
  const sharedResult = buildSharedActionFields(input);
  if (!sharedResult.ok) return sharedResult;

  if (typeof input.amount !== 'string' || !baseUnitAmountPattern.test(input.amount)) {
    return { ok: false, error: 'invalid_amount' };
  }

  if (
    typeof input.to !== 'string'
    || !ethereumAddressPattern.test(input.to)
    || zeroAddressPattern.test(input.to)
  ) {
    return { ok: false, error: 'invalid_address' };
  }

  return {
    ok: true,
    request: {
      action: {
        type: 'transfer',
        target: {
          kind: 'wallet',
          chainId: input.chainId,
          address: input.to,
        },
        transfer: {
          currency: input.currency,
          amount: input.amount,
        },
      },
      returnPath: sharedResult.returnPath,
      state: input.state,
      ...(input.initiatingOrigin === undefined ? {} : { initiatingOrigin: input.initiatingOrigin }),
    },
  };
}

function buildSharedActionFields(input: {
  returnPath?: string;
}): (
  | { ok: true; returnPath: string }
  | Extract<ReturnPathNormalizationResult, { ok: false }>
) {
  const returnPathResult = normalizeReturnPath(input.returnPath);
  if (!returnPathResult.ok) {
    return returnPathResult;
  }

  return {
    ok: true,
    returnPath: returnPathResult.returnPath,
  };
}
