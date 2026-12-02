import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { encodeBase64Url } from '../src/auth-flow-core.js';
import {
  ConnectActionValidationError,
  ConnectPopupBlockedError,
  ConnectReturnPathError,
  createSuperRareClient,
} from '../src/client.js';
import { ConnectBrowserLoginError } from '../src/index.js';
import type { TransferActionParams } from '../src/actions-flow-core.js';
import type {
  ConnectErc1155CheckoutTarget,
  ConnectErc721BatchOfferTarget,
  ConnectErc721DirectListingTarget,
  ConnectErc721OfferTarget,
  ConnectErc721ReleaseTarget,
  ConnectErc721ReserveAuctionTarget,
  ConnectLiquidEditionTarget,
} from '../src/auth-flow-core.js';
import type { SuperRareConnectApiError } from '../src/errors.js';
import type { ConnectIntent } from '../src/status-core.js';
import type { ConnectPopupWindow } from '../src/popup-core.js';
import type { ConnectSessionStorage } from '../src/session-storage-core.js';
import type { ConnectAuthCredentials } from '../src/api.js';

const realSetTimeout = globalThis.setTimeout;

const loginIntentBodySchema = z.object({ pkce: z.object({ codeChallenge: z.string() }) });
const codeVerifierBodySchema = z.object({ codeVerifier: z.string() });

const s256 = async (codeVerifier: string): Promise<string> => encodeBase64Url(
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))),
);

const directListingTarget: ConnectErc721DirectListingTarget = {
  kind: 'erc721-direct-listing',
  chainId: 1,
  contract: '0x1234567890123456789012345678901234567890',
  tokenId: '123',
};

const reserveAuctionTarget: ConnectErc721ReserveAuctionTarget = {
  kind: 'erc721-reserve-auction',
  chainId: 1,
  contract: '0x1234567890123456789012345678901234567890',
  tokenId: '123',
};

const releaseTarget: ConnectErc721ReleaseTarget = {
  kind: 'erc721-release',
  chainId: 1,
  contract: '0x1234567890123456789012345678901234567890',
};

const checkoutTarget: ConnectErc1155CheckoutTarget = {
  kind: 'erc1155-checkout',
  chainId: 1,
  items: [
    {
      kind: 'listing',
      contract: '0x1234567890123456789012345678901234567890',
      seller: '0x2222222222222222222222222222222222222222',
      tokenId: '123',
      quantity: '2',
      expected: { currency: 'ETH', unitPrice: '1.2' },
    },
  ],
};

const offerTarget: ConnectErc721OfferTarget = {
  kind: 'erc721-offer',
  chainId: 1,
  contract: '0x1234567890123456789012345678901234567890',
  tokenId: '123',
};

const batchOfferTarget: ConnectErc721BatchOfferTarget = {
  kind: 'erc721-batch-offer',
  chainId: 1,
  creator: '0x2222222222222222222222222222222222222222',
  root: '0xroot',
};

const liquidEditionTarget: ConnectLiquidEditionTarget = {
  kind: 'liquid-edition',
  chainId: 11155111,
  contract: '0x5547E40bAb6f1e967F0031A53Ea288dC22cbFA5a',
};

// Relative to the clock so tests never expire an intent on a fixed future
// date (the deadline logic compares expiresAt against Date.now()).
const futureExpiry = (): string => new Date(Date.now() + 30 * 60_000).toISOString();
const credentialStorageKey = 'superrare.connect.session:https%3A%2F%2Frare-api.test';
const storedCredentials = (): ConnectAuthCredentials => ({
  session: {
    sessionId: 'connect_session_123',
    userId: 'user_123',
    address: '0x0000000000000000000000000000000000000001',
    expiresAt: futureExpiry(),
  },
  refreshToken: 'connect_refresh_stored',
  refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
});

type EmittedMessage = { origin: string; data: unknown; source?: unknown };

function createMessageEmitter(): {
  messageEvents: { subscribe: (listener: (event: EmittedMessage) => void) => () => void };
  emit: (event: EmittedMessage) => void;
  listenerCount: () => number;
} {
  const listeners = new Set<(event: EmittedMessage) => void>();

  return {
    messageEvents: {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    emit(event) {
      listeners.forEach((listener) => {
        listener(event);
      });
    },
    listenerCount: () => listeners.size,
  };
}

function createPopupStub(): ConnectPopupWindow & { replacedUrls: string[] } {
  const replacedUrls: string[] = [];
  const popup = {
    closed: false,
    replacedUrls,
    close(): void {
      popup.closed = true;
    },
    location: {
      replace(url: string): void {
        replacedUrls.push(url);
      },
    },
  };
  return popup;
}

function loginIntentCreationResponse(): Response {
  return jsonResponse({
    data: {
      intentId: 'connect_intent_login',
      url: 'https://connect.superrare.test/login?intentId=connect_intent_login',
      expiresAt: futureExpiry(),
    },
  });
}

const authCallbackMessage = {
  type: 'superrare-connect:auth-callback',
  intentId: 'connect_intent_login',
  state: 'state_login',
  code: 'connect_auth_code_login',
};

const sessionResponse = (): Response => jsonResponse({
  data: {
    session: {
      sessionId: 'connect_session_login',
      userId: 'user_login',
      address: '0x0000000000000000000000000000000000000009',
      expiresAt: futureExpiry(),
    },
    refreshToken: 'connect_refresh_login',
    refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
  },
});

// What Rare API answers a claim with until the hosted login completes.
const claimNotCompletedResponse = (): Response =>
  jsonResponse({ error: 'Hosted login has not completed yet' }, { status: 409 });

const claimIssuedResponse = (): Response => jsonResponse({
  data: {
    code: 'connect_auth_code_claimed',
    intentId: 'connect_intent_login',
    state: 'state_login',
    expiresAt: futureExpiry(),
  },
});

function createVisibilityEmitter(): {
  visibilityEvents: { subscribe: (listener: (visible: boolean) => void) => () => void };
  emit: (visible: boolean) => void;
  listenerCount: () => number;
} {
  const listeners = new Set<(visible: boolean) => void>();

  return {
    visibilityEvents: {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    emit(visible) {
      listeners.forEach((listener) => {
        listener(visible);
      });
    },
    listenerCount: () => listeners.size,
  };
}

// Records every window the client opens, with the URL it opened at: a
// prepared login opens straight at the hosted page, an unprepared one blank.
function createPopupOpenRecorder(): {
  open: (url: string, target: string, features: string) => ConnectPopupWindow;
  opened: Array<{ url: string; popup: ReturnType<typeof createPopupStub> }>;
} {
  const opened: Array<{ url: string; popup: ReturnType<typeof createPopupStub> }> = [];

  return {
    open(url) {
      const popup = createPopupStub();
      opened.push({ url, popup });
      return popup;
    },
    opened,
  };
}

// The standard login-capable client for the claim and prepared-login tests:
// intent creation, claim (409 unless overridden), exchange and profile
// through the fetch mock.
function createLoginTestClient(overrides: {
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  visibilityEvents?: ReturnType<typeof createVisibilityEmitter>['visibilityEvents'];
} = {}): {
  client: ReturnType<typeof createSuperRareClient>;
  emitter: ReturnType<typeof createMessageEmitter>;
  opened: ReturnType<typeof createPopupOpenRecorder>['opened'];
} {
  const emitter = createMessageEmitter();
  const recorder = createPopupOpenRecorder();
  const client = createSuperRareClient({
    apiUrl: 'https://rare-api.test',
    createState: () => 'state_login',
    popup: {
      open: recorder.open,
      messageEvents: emitter.messageEvents,
      ...(overrides.visibilityEvents === undefined ? {} : { visibilityEvents: overrides.visibilityEvents }),
    },
    fetch: overrides.fetch ?? (async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
      if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
      if (request.url.endsWith('/v1/connect/auth/claim')) return claimNotCompletedResponse();
      if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
      return loginIntentCreationResponse();
    }),
    sessionStorage: createMemoryStorage(),
  });

  return { client, emitter, opened: recorder.opened };
}

// A terminal poll answer for any intent watcher, so action tests running on
// fake timers can settle their watcher with one 2s advance instead of
// leaking a polling loop past the test.
function completedIntentStatusResponse(request: Request): Response {
  return jsonResponse({
    data: {
      intentId: new URL(request.url).pathname.split('/').pop() ?? 'connect_intent',
      type: 'buy',
      status: 'completed',
      returnPath: '/',
      expiresAt: futureExpiry(),
    },
  });
}

describe('createSuperRareClient', () => {
  it('clears stored Connect sessions', async () => {
    const storage = createMemoryStorage();
    storage.setItem(credentialStorageKey, JSON.stringify(storedCredentials()));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      sessionStorage: storage,
    });

    client.auth.clearSession();

    expect(client.auth.getSession()).toBeUndefined();
    expect(storage.getItem(credentialStorageKey)).toBeNull();
  });

  it('notifies auth listeners when sessions change and unsubscribe stops future calls', async () => {
    const listener = vi.fn();
    const emitter = createMessageEmitter();
    const popups: Array<ReturnType<typeof createPopupStub>> = [];
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: {
        open: () => {
          const popup = createPopupStub();
          popups.push(popup);
          return popup;
        },
        messageEvents: emitter.messageEvents,
      },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const unsubscribe = client.auth.onChange(listener);

    const completeLogin = async (): Promise<void> => {
      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(popups[popups.length - 1]?.replacedUrls).toHaveLength(1);
      });
      emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
      await resultPromise;
    };

    await completeLogin();
    await client.auth.logout();
    unsubscribe();
    await completeLogin();

    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls).toEqual([
      [expect.objectContaining({ sessionId: 'connect_session_login' })],
      [undefined],
    ]);
  });

  it('clears the local session and revokes the persisted refresh credential on logout', async () => {
    const storage = createMemoryStorage();
    storage.setItem(credentialStorageKey, JSON.stringify(storedCredentials()));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        expect(request.url).toBe('https://rare-api.test/v1/connect/auth/logout');
        expect(await request.json()).toEqual({ refreshToken: 'connect_refresh_stored' });
        return jsonResponse({ data: { revoked: true } });
      },
      sessionStorage: storage,
    });

    await client.auth.logout();

    expect(client.auth.getSession()).toBeUndefined();
  });

  it('gets remote session state with the stored local session', async () => {
    const storage = createMemoryStorage();
    storage.setItem(credentialStorageKey, JSON.stringify(storedCredentials()));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);

        expect(request.url).toBe('https://rare-api.test/v1/connect/session');
        expect(request.headers.get('authorization')).toBe('Bearer connect_session_123');

        return jsonResponse({
          data: {
            authenticated: true,
            session: {
              sessionId: 'connect_session_123',
              userId: 'user_123',
              address: '0x0000000000000000000000000000000000000001',
              expiresAt: futureExpiry(),
            },
          },
        });
      },
      sessionStorage: storage,
    });

    await expect(client.auth.getRemoteSession()).resolves.toMatchObject({
      authenticated: true,
    });
  });

  it('gets current user with the stored local session', async () => {
    const storage = createMemoryStorage();
    storage.setItem(credentialStorageKey, JSON.stringify(storedCredentials()));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);

        expect(request.url).toBe('https://rare-api.test/v1/connect/users/me');
        expect(request.headers.get('authorization')).toBe('Bearer connect_session_123');

        return jsonResponse({
          data: {
            address: '0x0000000000000000000000000000000000000001',
            username: 'artist',
            fullName: 'Artist Name',
            avatarUri: null,
          },
        });
      },
      sessionStorage: storage,
    });

    await expect(client.auth.me()).resolves.toEqual({
      address: '0x0000000000000000000000000000000000000001',
      username: 'artist',
      fullName: 'Artist Name',
      avatarUri: null,
    });
  });

  it('exposes user.me as the public user namespace', async () => {
    const storage = createMemoryStorage();
    storage.setItem(credentialStorageKey, JSON.stringify(storedCredentials()));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      fetch: async () => jsonResponse({
        data: {
          address: '0x0000000000000000000000000000000000000001',
          username: 'artist',
          fullName: 'Artist Name',
          avatarUri: null,
        },
      }),
      sessionStorage: storage,
    });

    await expect(client.user.me()).resolves.toMatchObject({
      username: 'artist',
    });
  });

  it('starts checkout intents through checkout.start and opens them in their window', async () => {
    vi.useFakeTimers();
    try {
      const popup = createPopupStub();
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        connectUrl: 'https://connect.staging.test',
        createState: () => 'state_checkout',
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'GET') return completedIntentStatusResponse(request);

          expect(request.url).toBe('https://rare-api.test/v1/connect/intents');
          expect(await request.json()).toEqual({
            action: {
              type: 'checkout',
              target: checkoutTarget,
            },
            returnPath: '/thanks',
            state: 'state_checkout',
          });

          return jsonResponse({
            data: {
              intentId: 'connect_intent_checkout',
              url: 'https://connect.superrare.test/action/connect_intent_checkout/start?executionSessionId=execution_session_123',
              expiresAt: '2026-06-22T00:00:00.000Z',
            },
          });
        },
        sessionStorage: false,
      });

      await expect(client.checkout.start({
        target: checkoutTarget,
        returnPath: '/thanks',
      })).resolves.toMatchObject({
        intentId: 'connect_intent_checkout',
        url: 'https://connect.staging.test/action/connect_intent_checkout/start?executionSessionId=execution_session_123',
      });
      expect(popup.replacedUrls).toEqual([
        'https://connect.staging.test/action/connect_intent_checkout/start?executionSessionId=execution_session_123&display=popup',
      ]);

      await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces backend local hosted URL origin and clears the backend port', async () => {
    vi.useFakeTimers();
    try {
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        connectUrl: 'https://connect-com-bc4d-784573620320.us-east1.run.app',
        createState: () => 'state_buy',
        popup: { open: () => createPopupStub() },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'GET') return completedIntentStatusResponse(request);
          return jsonResponse({
            data: {
              intentId: 'connect_intent_b6e82512-1318-4a61-89d0-9cda854eae15',
              url: 'https://0.0.0.0:3000/action/connect_intent_b6e82512-1318-4a61-89d0-9cda854eae15',
              expiresAt: '2026-06-22T00:00:00.000Z',
            },
          });
        },
        sessionStorage: false,
      });

      await expect(client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1000000000000' },
        returnPath: '/buy/complete',
      })).resolves.toMatchObject({
        intentId: 'connect_intent_b6e82512-1318-4a61-89d0-9cda854eae15',
        url: 'https://connect-com-bc4d-784573620320.us-east1.run.app/action/connect_intent_b6e82512-1318-4a61-89d0-9cda854eae15',
      });

      await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts bid intents through actions.bid', async () => {
    vi.useFakeTimers();
    try {
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_bid',
        popup: { open: () => createPopupStub() },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'GET') return completedIntentStatusResponse(request);

          expect(await request.json()).toEqual({
            action: {
              type: 'bid',
              target: reserveAuctionTarget,
              bid: { currency: 'ETH', amount: '1.2' },
            },
            returnPath: '/bid/complete',
            state: 'state_bid',
          });

          return jsonResponse({
            data: {
              intentId: 'connect_intent_bid',
              url: 'https://connect.superrare.test/action/connect_intent_bid',
              expiresAt: '2026-06-22T00:00:00.000Z',
            },
          });
        },
        sessionStorage: false,
      });

      await expect(client.actions.bid({
        target: reserveAuctionTarget,
        bid: { currency: 'ETH', amount: '1.2' },
        returnPath: '/bid/complete',
      })).resolves.toMatchObject({
        intentId: 'connect_intent_bid',
      });

      await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts liquid edition buy and sell intents through actions.buy and actions.sell', async () => {
    vi.useFakeTimers();
    try {
      const createdIntentRequests: unknown[] = [];
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_liquid',
        popup: { open: () => createPopupStub() },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'GET') return completedIntentStatusResponse(request);

          createdIntentRequests.push(await request.json());
          return connectIntentCreationResponse(`connect_intent_liquid_${createdIntentRequests.length}`);
        },
        sessionStorage: false,
      });

      await expect(client.actions.buy({
        target: liquidEditionTarget,
        spend: { currency: 'RARE', amount: '307019230590695710510' },
        maxSlippageBps: 100,
        payment: { method: 'wallet' },
        returnPath: '/liquid/complete',
      })).resolves.toMatchObject({ intentId: 'connect_intent_liquid_1' });
      await expect(client.actions.sell({
        target: liquidEditionTarget,
        sell: { amount: '44065473704606179946' },
        receive: { currency: 'USDC' },
        minReceived: '68306625',
        returnPath: '/liquid/complete',
      })).resolves.toMatchObject({ intentId: 'connect_intent_liquid_2' });

      expect(createdIntentRequests).toEqual([
        {
          action: {
            type: 'buy',
            target: liquidEditionTarget,
            spend: { currency: 'RARE', amount: '307019230590695710510' },
            maxSlippageBps: 100,
          },
          returnPath: '/liquid/complete',
          state: 'state_liquid',
          payment: { method: 'wallet' },
        },
        {
          action: {
            type: 'sell',
            target: liquidEditionTarget,
            sell: { amount: '44065473704606179946' },
            receive: { currency: 'USDC' },
            minReceived: '68306625',
          },
          returnPath: '/liquid/complete',
          state: 'state_liquid',
        },
      ]);

      await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects invalid liquid edition parameters before opening a window or creating an intent', async () => {
    const open = vi.fn(() => createPopupStub());
    const fetchImplementation = vi.fn(async () => connectIntentCreationResponse('connect_intent_liquid'));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_liquid',
      popup: { open },
      fetch: fetchImplementation,
      sessionStorage: false,
    });

    const decimalSpend = client.actions.buy({
      target: liquidEditionTarget,
      spend: { currency: 'ETH', amount: '0.01' },
    });
    await expect(decimalSpend).rejects.toBeInstanceOf(ConnectActionValidationError);
    await expect(decimalSpend).rejects.toMatchObject({ code: 'invalid_amount' });
    await expect(client.actions.sell({
      target: liquidEditionTarget,
      sell: { amount: '44065473704606179946' },
      receive: { currency: 'ETH' },
      minReceived: '0',
    })).rejects.toMatchObject({ code: 'invalid_min_received' });
    await expect(client.actions.sell({
      target: liquidEditionTarget,
      sell: { amount: '44065473704606179946' },
      receive: { currency: 'ETH' },
      maxSlippageBps: 501,
    })).rejects.toMatchObject({ code: 'invalid_max_slippage_bps' });
    await expect(client.actions.sell({
      target: liquidEditionTarget,
      sell: { amount: '44065473704606179946' },
      receive: { currency: 'ETH' },
      returnPath: 'https://evil.example/liquid',
    })).rejects.toBeInstanceOf(ConnectReturnPathError);

    expect(open).not.toHaveBeenCalled();
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it.each([
    { type: 'sell', targetKind: 'liquid-edition' },
    { type: 'future-action', targetKind: 'future-target' },
  ])('closes the window once a $type intent settles', async ({ type, targetKind }) => {
    vi.useFakeTimers();
    try {
      const popup = createPopupStub();
      const settled: ConnectIntent[] = [];
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_liquid',
        onIntentSettled: (intent) => {
          settled.push(intent);
        },
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'POST') return connectIntentCreationResponse('connect_intent_liquid');

          return jsonResponse({
            data: {
              intentId: 'connect_intent_liquid',
              type,
              status: 'completed',
              returnPath: '/liquid/complete',
              expiresAt: futureExpiry(),
              resolvedActionSnapshot: {
                actionKey: '11155111-0x5547e40bab6f1e967f0031a53ea288dc22cbfa5a-liquid-sell-eth',
                actionType: type,
                resolvedAt: '2026-09-30T00:00:00.000Z',
                targetKind,
                terms: { available: true },
              },
              result: { transactionHash: '0xtransaction' },
            },
          });
        },
        sessionStorage: false,
      });

      await client.actions.sell({
        target: liquidEditionTarget,
        sell: { amount: '44065473704606179946' },
        receive: { currency: 'ETH' },
        returnPath: '/liquid/complete',
      });
      await vi.advanceTimersByTimeAsync(2000);

      expect(popup.closed).toBe(true);
      expect(settled).toHaveLength(1);
      expect(settled[0]).toMatchObject({ type, status: 'completed' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts settle intents through actions.settle and opens the hosted URL in its window', async () => {
    vi.useFakeTimers();
    try {
      const popup = createPopupStub();
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_settle',
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'GET') return completedIntentStatusResponse(request);

          expect(request.url).toBe('https://rare-api.test/v1/connect/intents');
          expect(await request.json()).toEqual({
            action: {
              type: 'settle',
              target: reserveAuctionTarget,
            },
            returnPath: '/settle/complete',
            state: 'state_settle',
          });

          return jsonResponse({
            data: {
              intentId: 'connect_intent_settle',
              url: 'https://connect.superrare.test/action/connect_intent_settle',
              expiresAt: '2026-06-22T00:00:00.000Z',
            },
          });
        },
        sessionStorage: false,
      });

      await expect(client.actions.settle({
        target: reserveAuctionTarget,
        returnPath: '/settle/complete',
      })).resolves.toMatchObject({
        intentId: 'connect_intent_settle',
        url: 'https://connect.superrare.test/action/connect_intent_settle',
      });
      expect(popup.replacedUrls).toEqual([
        'https://connect.superrare.test/action/connect_intent_settle?display=popup',
      ]);

      await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a transfer through actions.transfer and reports the completed intent', async () => {
    vi.useFakeTimers();
    try {
      const popup = createPopupStub();
      const settled: ConnectIntent[] = [];
      const createdIntentRequests: unknown[] = [];
      const recipient = '0x52908400098527886E0F7030069857D2E4169EE7';
      const transferIntent = {
        intentId: 'connect_intent_transfer',
        type: 'transfer',
        status: 'completed',
        returnPath: '/credits/complete',
        expiresAt: futureExpiry(),
        resolvedActionSnapshot: {
          actionKey: `11155111-${recipient}-transfer-USDC`,
          actionType: 'transfer',
          resolvedAt: '2026-10-01T00:00:00.000Z',
          targetKind: 'wallet',
          terms: {
            available: true,
            amount: '25000000',
            currency: 'USDC',
            recipient,
          },
        },
        result: {
          transactionHash: '0x9b1f0c4f0a5d4a3c2a1b0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b',
        },
      };
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_transfer',
        onIntentSettled: (intent) => {
          settled.push(intent);
        },
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.method === 'GET') return jsonResponse({ data: transferIntent });

          expect(request.url).toBe('https://rare-api.test/v1/connect/intents');
          createdIntentRequests.push(await request.json());
          return connectIntentCreationResponse('connect_intent_transfer');
        },
        sessionStorage: false,
      });

      await expect(client.actions.transfer({
        chainId: 11155111,
        to: recipient,
        currency: 'USDC',
        amount: '25000000',
        returnPath: '/credits/complete',
      })).resolves.toMatchObject({
        intentId: 'connect_intent_transfer',
        url: 'https://connect.superrare.test/intents/connect_intent_transfer',
      });
      expect(createdIntentRequests).toEqual([
        {
          action: {
            type: 'transfer',
            target: { kind: 'wallet', chainId: 11155111, address: recipient },
            transfer: { currency: 'USDC', amount: '25000000' },
          },
          returnPath: '/credits/complete',
          state: 'state_transfer',
        },
      ]);
      expect(popup.replacedUrls).toEqual([
        'https://connect.superrare.test/intents/connect_intent_transfer?display=popup',
      ]);

      await vi.advanceTimersByTimeAsync(2000);

      expect(popup.closed).toBe(true);
      expect(settled).toEqual([transferIntent]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the transfer only after beforeOpen resolves', async () => {
    vi.useFakeTimers();
    try {
      const popup = createPopupStub();
      const urlsWhenCalled: string[][] = [];
      let finishLinking: () => void = () => {};
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_transfer',
        popup: { open: () => popup },
        fetch: async () => connectIntentCreationResponse('connect_intent_transfer'),
        sessionStorage: false,
      });

      const transfer = client.actions.transfer({
        chainId: 1,
        to: '0x52908400098527886E0F7030069857D2E4169EE7',
        currency: 'USDC',
        amount: '25000000',
        beforeOpen: async (intent) => {
          urlsWhenCalled.push([...popup.replacedUrls]);
          expect(intent).toEqual({
            intentId: 'connect_intent_transfer',
            url: 'https://connect.superrare.test/intents/connect_intent_transfer',
            expiresAt: '2026-06-22T00:00:00.000Z',
          });
          await new Promise<void>((resolve) => {
            finishLinking = resolve;
          });
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(urlsWhenCalled).toEqual([[]]);
      expect(popup.replacedUrls).toEqual([]);

      finishLinking();
      await expect(transfer).resolves.toMatchObject({ intentId: 'connect_intent_transfer' });
      expect(popup.replacedUrls).toEqual([
        'https://connect.superrare.test/intents/connect_intent_transfer?display=popup',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the window without showing the transfer when beforeOpen fails', async () => {
    const popup = createPopupStub();
    const linkingFailed = new Error('order link failed');
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_transfer',
      popup: { open: () => popup },
      fetch: async () => connectIntentCreationResponse('connect_intent_transfer'),
      sessionStorage: false,
    });

    await expect(client.actions.transfer({
      chainId: 1,
      to: '0x52908400098527886E0F7030069857D2E4169EE7',
      currency: 'USDC',
      amount: '25000000',
      beforeOpen: async () => {
        throw linkingFailed;
      },
    })).rejects.toBe(linkingFailed);
    expect(popup.replacedUrls).toEqual([]);
    expect(popup.closed).toBe(true);
  });

  it('rejects with the beforeOpen error even if closing the window throws', async () => {
    const linkingFailed = new Error('order link failed');
    const popup: ConnectPopupWindow & { replacedUrls: string[] } = {
      closed: false,
      replacedUrls: [],
      close(): void {
        throw new Error('window already gone');
      },
      location: {
        replace(url: string): void {
          popup.replacedUrls.push(url);
        },
      },
    };
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_transfer',
      popup: { open: () => popup },
      fetch: async () => connectIntentCreationResponse('connect_intent_transfer'),
      sessionStorage: false,
    });

    await expect(client.actions.transfer({
      chainId: 1,
      to: '0x52908400098527886E0F7030069857D2E4169EE7',
      currency: 'USDC',
      amount: '25000000',
      beforeOpen: async () => {
        throw linkingFailed;
      },
    })).rejects.toBe(linkingFailed);
    expect(popup.replacedUrls).toEqual([]);
  });

  it('rejects invalid transfer parameters before opening a window or creating an intent', async () => {
    const open = vi.fn(() => createPopupStub());
    const fetchImplementation = vi.fn(async () => connectIntentCreationResponse('connect_intent_transfer'));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_transfer',
      popup: { open },
      fetch: fetchImplementation,
      sessionStorage: false,
    });
    const transfer: Omit<TransferActionParams, 'amount'> = {
      chainId: 1,
      to: '0x52908400098527886E0F7030069857D2E4169EE7',
      currency: 'ETH',
    };

    const decimalAmount = client.actions.transfer({ ...transfer, amount: '0.05' });
    await expect(decimalAmount).rejects.toBeInstanceOf(ConnectActionValidationError);
    await expect(decimalAmount).rejects.toMatchObject({ code: 'invalid_amount' });
    await expect(client.actions.transfer({ ...transfer, amount: '0' }))
      .rejects.toMatchObject({ code: 'invalid_amount' });
    await expect(client.actions.transfer({ ...transfer, amount: '050000000000000000' }))
      .rejects.toMatchObject({ code: 'invalid_amount' });
    await expect(client.actions.transfer({
      ...transfer,
      // @ts-expect-error Amounts are base-unit strings.
      amount: 50000000000000000,
    })).rejects.toMatchObject({ code: 'invalid_amount' });
    await expect(client.actions.transfer({
      ...transfer,
      to: '0x5290840009852788',
      amount: '50000000000000000',
    })).rejects.toMatchObject({ code: 'invalid_address' });
    await expect(client.actions.transfer({
      ...transfer,
      amount: '50000000000000000',
      returnPath: 'https://evil.example/credits',
    })).rejects.toBeInstanceOf(ConnectReturnPathError);

    expect(open).not.toHaveBeenCalled();
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it('starts make, accept, and cancel offer intents through the offers namespace', async () => {
    vi.useFakeTimers();
    try {
    const replacedUrls: string[] = [];
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_offer',
      popup: {
        open: () => {
          const popup = createPopupStub();
          const recordingPopup = {
            ...popup,
            location: {
              replace(url: string): void {
                replacedUrls.push(url);
              },
            },
          };
          return recordingPopup;
        },
      },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.method === 'GET') return completedIntentStatusResponse(request);
        const body: unknown = await request.json();

        if (isConnectActionRequest(body, 'offer')) {
          expect(body).toEqual({
            action: {
              type: 'offer',
              target: offerTarget,
              offer: { currency: 'ETH', amount: '1.2' },
            },
            returnPath: '/offer/complete',
            state: 'state_offer',
          });
          return connectIntentCreationResponse('connect_intent_offer');
        }

        if (isConnectActionRequest(body, 'offer-accept')) {
          expect(body).toEqual({
            action: {
              type: 'offer-accept',
              target: offerTarget,
              expected: { currency: 'ETH', amount: '1.2' },
            },
            returnPath: '/offer/accept/complete',
            state: 'state_offer',
          });
          return connectIntentCreationResponse('connect_intent_offer_accept');
        }

        if (isConnectActionRequest(body, 'offer-cancel')) {
          expect(body).toEqual({
            action: {
              type: 'offer-cancel',
              target: batchOfferTarget,
            },
            returnPath: '/offer/cancel/complete',
            state: 'state_offer',
          });
          return connectIntentCreationResponse('connect_intent_offer_cancel');
        }

        throw new Error('Unexpected offer Connect request.');
      },
      sessionStorage: false,
    });

    await expect(client.offers.make({
      target: offerTarget,
      offer: { currency: 'ETH', amount: '1.2' },
      returnPath: '/offer/complete',
    })).resolves.toMatchObject({ intentId: 'connect_intent_offer' });
    await expect(client.offers.accept({
      target: offerTarget,
      expected: { currency: 'ETH', amount: '1.2' },
      returnPath: '/offer/accept/complete',
    })).resolves.toMatchObject({ intentId: 'connect_intent_offer_accept' });
    await expect(client.offers.cancel({
      target: batchOfferTarget,
      returnPath: '/offer/cancel/complete',
    })).resolves.toMatchObject({ intentId: 'connect_intent_offer_cancel' });

    expect(replacedUrls).toEqual([
      'https://connect.superrare.test/intents/connect_intent_offer?display=popup',
      'https://connect.superrare.test/intents/connect_intent_offer_accept?display=popup',
      'https://connect.superrare.test/intents/connect_intent_offer_cancel?display=popup',
    ]);

    await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports anonymous checkout, actions, and intent status without a Connect session', async () => {
    vi.useFakeTimers();
    try {
    const requestedUrls: string[] = [];
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_anonymous',
      popup: { open: () => createPopupStub() },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        requestedUrls.push(request.url);
        expect(request.headers.get('authorization')).toBeNull();

        if (request.method === 'GET') {
          // Watcher polls for the other intents arrive after the assertions;
          // a terminal answer settles each watcher.
          if (!request.url.endsWith('/connect_intent_bid')) {
            return completedIntentStatusResponse(request);
          }
          return jsonResponse({
            data: {
              intentId: 'connect_intent_bid',
              type: 'bid',
              status: 'pending',
              returnPath: '/bid/complete',
              expiresAt: '2026-06-22T00:00:00.000Z',
            },
          });
        }

        const body: unknown = await request.json();
        if (isConnectActionRequest(body, 'checkout')) {
          expect(body).toEqual({
            action: {
              type: 'checkout',
              target: checkoutTarget,
            },
            returnPath: '/checkout/complete',
            state: 'state_anonymous',
          });
          return connectIntentCreationResponse('connect_intent_checkout');
        }

        if (isConnectActionRequest(body, 'buy')) {
          expect(body).toEqual({
            action: {
              type: 'buy',
              target: directListingTarget,
              expected: { currency: 'ETH', price: '1.2' },
            },
            returnPath: '/buy/complete',
            state: 'state_anonymous',
          });
          return connectIntentCreationResponse('connect_intent_buy');
        }

        if (isConnectActionRequest(body, 'bid')) {
          expect(body).toEqual({
            action: {
              type: 'bid',
              target: reserveAuctionTarget,
              bid: { currency: 'ETH', amount: '1.2' },
            },
            returnPath: '/bid/complete',
            state: 'state_anonymous',
          });
          return connectIntentCreationResponse('connect_intent_bid');
        }

        if (isConnectActionRequest(body, 'mint')) {
          expect(body).toEqual({
            action: {
              type: 'mint',
              target: releaseTarget,
              purchase: { quantity: '2', currency: 'ETH', unitPrice: '0.5' },
            },
            returnPath: '/mint/complete',
            state: 'state_anonymous',
          });
          return connectIntentCreationResponse('connect_intent_mint');
        }

        throw new Error('Unexpected anonymous Connect request.');
      },
      sessionStorage: false,
    });

    await expect(client.checkout.start({
      target: checkoutTarget,
      returnPath: '/checkout/complete',
    })).resolves.toMatchObject({ intentId: 'connect_intent_checkout' });
    await expect(client.actions.buy({
      target: directListingTarget,
      expected: { currency: 'ETH', price: '1.2' },
      returnPath: '/buy/complete',
    })).resolves.toMatchObject({ intentId: 'connect_intent_buy' });
    await expect(client.actions.bid({
      target: reserveAuctionTarget,
      bid: { currency: 'ETH', amount: '1.2' },
      returnPath: '/bid/complete',
    })).resolves.toMatchObject({ intentId: 'connect_intent_bid' });
    await expect(client.actions.mint({
      target: releaseTarget,
      purchase: { quantity: '2', currency: 'ETH', unitPrice: '0.5' },
      returnPath: '/mint/complete',
    })).resolves.toMatchObject({ intentId: 'connect_intent_mint' });
    await expect(client.actions.getStatus({
      intentId: 'connect_intent_bid',
    })).resolves.toMatchObject({ status: 'pending' });

    expect(requestedUrls).toEqual([
      'https://rare-api.test/v1/connect/intents',
      'https://rare-api.test/v1/connect/intents',
      'https://rare-api.test/v1/connect/intents',
      'https://rare-api.test/v1/connect/intents',
      'https://rare-api.test/v1/connect/intents/connect_intent_bid',
    ]);

    await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens hosted intents in a sized popup and closes it once the intent settles', async () => {
    vi.useFakeTimers();
    try {
      const opened: Array<{ url: string; target: string; features: string }> = [];
      const replacedUrls: string[] = [];
      const settledStatuses: string[] = [];
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: {
          replace(url) {
            replacedUrls.push(url);
          },
        },
      };
      let statusRequests = 0;
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        popup: {
          width: 400,
          height: 640,
          open: (url, target, features) => {
            opened.push({ url, target, features });
            return popup;
          },
        },
        onIntentSettled: (intent) => {
          settledStatuses.push(intent.status);
        },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            statusRequests += 1;
            return jsonResponse({
              data: {
                intentId: 'connect_intent_buy',
                type: 'buy',
                status: statusRequests < 2 ? 'requires_user' : 'completed',
                returnPath: '/buy/complete',
                expiresAt: '2026-06-22T00:00:00.000Z',
              },
            });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await expect(client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      })).resolves.toMatchObject({ intentId: 'connect_intent_buy' });

      expect(opened).toHaveLength(1);
      expect(opened[0]?.url).toBe('about:blank');
      // Each action popup gets its own window name so a second action cannot
      // reuse (and its watcher close) the window of the first.
      expect(opened[0]?.target).toMatch(/^superrare-connect-intent-.+/);
      expect(opened[0]?.features).toContain('popup=yes');
      expect(opened[0]?.features).toContain('width=400');
      expect(opened[0]?.features).toContain('height=640');
      // The popup navigates with the display marker.
      expect(replacedUrls).toEqual([
        'https://connect.superrare.test/intents/connect_intent_buy?display=popup',
      ]);

      await vi.advanceTimersByTimeAsync(2000);
      expect(popup.closed).toBe(false);
      expect(settledStatuses).toEqual([]);

      await vi.advanceTimersByTimeAsync(2000);
      expect(popup.closed).toBe(true);
      expect(settledStatuses).toEqual(['completed']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the latest intent state when the user closes the popup early', async () => {
    vi.useFakeTimers();
    try {
      const settledStatuses: string[] = [];
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: { replace: () => undefined },
      };
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        popup: { open: () => popup },
        onIntentSettled: (intent) => {
          settledStatuses.push(intent.status);
        },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            return jsonResponse({
              data: {
                intentId: 'connect_intent_buy',
                type: 'buy',
                status: 'requires_user',
                returnPath: '/buy/complete',
                expiresAt: '2026-06-22T00:00:00.000Z',
              },
            });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      popup.closed = true;
      await vi.advanceTimersByTimeAsync(2000);
      expect(settledStatuses).toEqual(['requires_user']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to navigate to a non-web intent URL', async () => {
    // The hosted URL comes from Rare API, but it is the last thing standing
    // between the SDK and a real navigation: an executable URL must never
    // reach location.replace.
    const executableIntentResponse = (): Response => jsonResponse({
      data: {
        intentId: 'connect_intent_buy',
        url: 'javascript:alert(1)',
        expiresAt: '2026-06-22T00:00:00.000Z',
      },
    });
    const buyParams = {
      target: directListingTarget,
      expected: { currency: 'ETH', price: '1.2' },
      returnPath: '/buy/complete',
    } as const;

    const replacedUrls: string[] = [];
    const popup: ConnectPopupWindow = {
      closed: false,
      close(): void {
        popup.closed = true;
      },
      location: {
        replace(url: string): void {
          replacedUrls.push(url);
        },
      },
    };
    const popupClient = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_popup',
      popup: { open: () => popup },
      fetch: async () => executableIntentResponse(),
      sessionStorage: false,
    });

    await expect(popupClient.actions.buy(buyParams)).rejects.toThrow('Invalid Connect intent URL');
    expect(replacedUrls).toEqual([]);
    expect(popup.closed).toBe(true);
  });

  it('stops watching an action popup once the intent can no longer change', async () => {
    // Regression: the watcher used to poll forever. A buyer who walks away with
    // the window open kept the integrator's page hitting Rare API every 2s.
    vi.useFakeTimers();
    try {
      let statusRequests = 0;
      let pollsWithoutDeadline = 0;
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: { replace: () => undefined },
      };
      const settled: ConnectIntent[] = [];
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        onIntentSettled: (intent) => {
          settled.push(intent);
        },
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            statusRequests += 1;
            // Each poll must carry its own request deadline; one hung fetch
            // otherwise stalls the whole watcher.
            if (!(init?.signal instanceof AbortSignal)) pollsWithoutDeadline += 1;
            return jsonResponse({
              data: {
                intentId: 'connect_intent_buy',
                type: 'buy',
                status: 'requires_user',
                returnPath: '/buy/complete',
                // Already expired: the deadline plus its grace is in the past.
                expiresAt: '2020-01-01T00:00:00.000Z',
              },
            });
          }

          return jsonResponse({
            data: {
              intentId: 'connect_intent_buy',
              url: 'https://connect.superrare.test/intents/connect_intent_buy',
              expiresAt: '2020-01-01T00:00:00.000Z',
            },
          });
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      // An unparseable/past expiry falls back to a bounded window, so the
      // watcher runs — but it does not run forever.
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      const requestsAfterDeadline = statusRequests;
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(statusRequests).toBe(requestsAfterDeadline);
      // Only a KNOWN terminal outcome closes the buyer's window; a fallback
      // stop leaves it to the hosted page, which may be mid-payment.
      expect(popup.closed).toBe(false);
      // The documented deadline contract: the integrator hears about the stop,
      // and the payload can be non-terminal — their code must check status.
      expect(settled).toHaveLength(1);
      expect(settled[0]?.status).toBe('requires_user');
      expect(pollsWithoutDeadline).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops watching when the intent can no longer be read', async () => {
    vi.useFakeTimers();
    try {
      let statusRequests = 0;
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: { replace: () => undefined },
      };
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            statusRequests += 1;
            // Gone for good: retrying cannot make it readable.
            return jsonResponse({ error: 'Connect intent not found' }, { status: 404 });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      // One 4xx can be edge infrastructure having a moment; the watcher only
      // believes the second consecutive one.
      await vi.advanceTimersByTimeAsync(4000);
      expect(statusRequests).toBe(2);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(statusRequests).toBe(2);
      expect(popup.closed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports expired when the server says the intent expired', async () => {
    // Rare API never writes an `expired` status to the intent — expiry IS the
    // 410. Handing back the old requires_user would read as a flow still in
    // progress; the honest terminal answer is expired. The window stays open:
    // only the hosted page knows whether closing mid-payment is safe.
    vi.useFakeTimers();
    try {
      let statusRequests = 0;
      const settled: ConnectIntent[] = [];
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: { replace: () => undefined },
      };
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        onIntentSettled: (intent) => {
          settled.push(intent);
        },
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            statusRequests += 1;
            if (statusRequests === 1) {
              return jsonResponse({
                data: {
                  intentId: 'connect_intent_buy',
                  type: 'buy',
                  status: 'requires_user',
                  returnPath: '/buy/complete',
                  expiresAt: futureExpiry(),
                },
              });
            }
            return jsonResponse({ error: 'Connect intent expired' }, { status: 410 });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      await vi.advanceTimersByTimeAsync(6000);

      // One 410 is definitive: rare-api only answers it for expiry, so the
      // watcher does not spend a confirmation tick on it.
      expect(statusRequests).toBe(2);
      expect(popup.closed).toBe(false);
      expect(settled).toHaveLength(1);
      expect(settled[0]?.status).toBe('expired');
      expect(settled[0]?.intentId).toBe('connect_intent_buy');
    } finally {
      vi.useRealTimers();
    }
  });

  it('breaks the gone streak when a retryable failure interrupts it', async () => {
    // 404 → 503 → 404 is not "two consecutive" gone answers: the 503 says the
    // server is having a moment, so the count starts over — and a healthy
    // answer afterwards proves the watcher was right to keep going.
    vi.useFakeTimers();
    try {
      let statusRequests = 0;
      const settled: ConnectIntent[] = [];
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: { replace: () => undefined },
      };
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        onIntentSettled: (intent) => {
          settled.push(intent);
        },
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            statusRequests += 1;
            if (statusRequests === 1 || statusRequests === 3) {
              return jsonResponse({ error: 'not found' }, { status: 404 });
            }
            if (statusRequests === 2) {
              return jsonResponse({ error: 'unavailable' }, { status: 503 });
            }
            return jsonResponse({
              data: {
                intentId: 'connect_intent_buy',
                type: 'buy',
                status: 'completed',
                returnPath: '/buy/complete',
                expiresAt: futureExpiry(),
              },
            });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      await vi.advanceTimersByTimeAsync(10_000);

      expect(statusRequests).toBe(4);
      expect(settled).toHaveLength(1);
      expect(settled[0]?.status).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not replay a stale snapshot when the close-tick reread says gone', async () => {
    // processing seen, then the buyer closes on a tick that 410s, and the
    // bounded reread 410s too: reporting the old `processing` would tell the
    // integrator a disowned intent is still in flight. The 410 is the expiry
    // and is reported as such.
    vi.useFakeTimers();
    try {
      let statusRequests = 0;
      const settled: ConnectIntent[] = [];
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: { replace: () => undefined },
      };
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        onIntentSettled: (intent) => {
          settled.push(intent);
        },
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            statusRequests += 1;
            if (statusRequests === 1) {
              return jsonResponse({
                data: {
                  intentId: 'connect_intent_buy',
                  type: 'buy',
                  status: 'processing',
                  returnPath: '/buy/complete',
                  expiresAt: futureExpiry(),
                },
              });
            }
            popup.closed = true;
            return jsonResponse({ error: 'Connect intent expired' }, { status: 410 });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      await vi.advanceTimersByTimeAsync(6000);

      expect(settled).toHaveLength(1);
      expect(settled[0]?.status).toBe('expired');
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-reads before reporting an early close whose last poll failed', async () => {
    // People close the window right when the status changes. If the tick that
    // saw the close also failed, the known state is 2s old — a success would
    // be reported as `processing`. The close branch re-reads first.
    vi.useFakeTimers();
    try {
      let statusRequests = 0;
      const settled: ConnectIntent[] = [];
      const popup: ConnectPopupWindow = {
        closed: false,
        close: () => {
          popup.closed = true;
        },
        location: { replace: () => undefined },
      };
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        onIntentSettled: (intent) => {
          settled.push(intent);
        },
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            statusRequests += 1;
            if (statusRequests === 1) {
              return jsonResponse({
                data: {
                  intentId: 'connect_intent_buy',
                  type: 'buy',
                  status: 'processing',
                  returnPath: '/buy/complete',
                  expiresAt: futureExpiry(),
                },
              });
            }
            if (statusRequests === 2) {
              // The buyer closes on the tick whose poll also fails: the known
              // state is now one interval old.
              popup.closed = true;
              return jsonResponse({ error: 'flaky edge' }, { status: 503 });
            }
            return jsonResponse({
              data: {
                intentId: 'connect_intent_buy',
                type: 'buy',
                status: 'completed',
                returnPath: '/buy/complete',
                expiresAt: futureExpiry(),
              },
            });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      await vi.advanceTimersByTimeAsync(6000);

      expect(statusRequests).toBe(3);
      expect(settled).toHaveLength(1);
      expect(settled[0]?.status).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives each concurrent action popup its own window', async () => {
    // Fake timers + terminal poll responses: both watchers settle inside the
    // test instead of polling in the background until their fallback deadline.
    vi.useFakeTimers();
    try {
      const openedTargets: string[] = [];
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_popup',
        popup: {
          open: (_url, target) => {
            openedTargets.push(target);
            return {
              closed: false,
              close: () => undefined,
              location: { replace: () => undefined },
            };
          },
        },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);

          if (request.method === 'GET') {
            return jsonResponse({
              data: {
                intentId: 'connect_intent_buy',
                type: 'buy',
                status: 'completed',
                returnPath: '/buy/complete',
                expiresAt: futureExpiry(),
              },
            });
          }

          return connectIntentCreationResponse('connect_intent_buy');
        },
        sessionStorage: false,
      });

      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });
      await client.actions.buy({
        target: directListingTarget,
        expected: { currency: 'ETH', price: '1.2' },
        returnPath: '/buy/complete',
      });

      expect(openedTargets).toHaveLength(2);
      // Two buys must not share a browsing context: the first watcher would
      // otherwise close the window the second is being paid in.
      expect(new Set(openedTargets).size).toBe(2);

      await vi.advanceTimersByTimeAsync(2000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws when the window cannot be opened, before creating an intent', async () => {
    // There is no same-page fallback: a blocked window fails the whole action
    // with a typed error, and no intent has been created for it.
    const fetchImplementation = vi.fn(async () => connectIntentCreationResponse('connect_intent_buy'));
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_popup',
      popup: { open: () => null },
      fetch: fetchImplementation,
      sessionStorage: false,
    });

    await expect(client.actions.buy({
      target: directListingTarget,
      expected: { currency: 'ETH', price: '1.2' },
      returnPath: '/buy/complete',
    })).rejects.toBeInstanceOf(ConnectPopupBlockedError);
    expect(fetchImplementation).not.toHaveBeenCalled();
  });
});

describe('auth.login claims a result the posted callback never delivered', () => {
  const connectOrigin = 'https://connect.superrare.test';

  it('claims the code from Rare API when the window closes without a callback', async () => {
    // The hosted page posts its callback and closes itself; a suspended
    // opener (iOS) never gets the message. Finding the window closed, the
    // SDK asks Rare API instead of reporting a cancel.
    vi.useFakeTimers();
    try {
      const requestedPaths: string[] = [];
      const codeChallenges: string[] = [];
      const codeVerifiers: string[] = [];
      const { client, opened } = createLoginTestClient({
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          requestedPaths.push(new URL(request.url).pathname);
          if (request.url.endsWith('/v1/connect/intents')) {
            codeChallenges.push(loginIntentBodySchema.parse(await request.clone().json()).pkce.codeChallenge);
          }
          if (request.url.endsWith('/v1/connect/auth/claim')) {
            const body: unknown = await request.json();
            expect(body).toEqual({
              intentId: 'connect_intent_login',
              state: 'state_login',
              codeVerifier: expect.any(String),
            });
            codeVerifiers.push(codeVerifierBodySchema.parse(body).codeVerifier);
            return claimIssuedResponse();
          }
          if (request.url.endsWith('/v1/connect/auth/exchange')) {
            const body: unknown = await request.json();
            expect(body).toEqual({
              intentId: 'connect_intent_login',
              state: 'state_login',
              code: 'connect_auth_code_claimed',
              codeVerifier: expect.any(String),
            });
            codeVerifiers.push(codeVerifierBodySchema.parse(body).codeVerifier);
            return sessionResponse();
          }
          if (request.url.endsWith('/v1/connect/users/me')) {
            return jsonResponse({ error: 'nope' }, { status: 500 });
          }
          return loginIntentCreationResponse();
        },
      });

      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
      });
      const openedWindow = opened[0];
      if (openedWindow === undefined) throw new Error('expected a window');

      openedWindow.popup.closed = true;
      await vi.advanceTimersByTimeAsync(2000);

      const result = await resultPromise;
      expect(result.status).toBe('authenticated');
      expect(client.auth.getSession()?.sessionId).toBe('connect_session_login');
      const [claimVerifier, exchangeVerifier] = codeVerifiers;
      if (claimVerifier === undefined) throw new Error('expected a claim');
      expect(exchangeVerifier).toBe(claimVerifier);
      expect(codeChallenges).toEqual([await s256(claimVerifier)]);
      expect(requestedPaths).toEqual([
        '/v1/connect/intents',
        '/v1/connect/auth/claim',
        '/v1/connect/auth/exchange',
        '/v1/connect/users/me',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('claims the code when the page becomes visible again', async () => {
    const visibility = createVisibilityEmitter();
    const claims: number[] = [];
    const { client, opened } = createLoginTestClient({
      visibilityEvents: visibility.visibilityEvents,
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/claim')) {
          claims.push(Date.now());
          return claimIssuedResponse();
        }
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) {
          return jsonResponse({ error: 'nope' }, { status: 500 });
        }
        return loginIntentCreationResponse();
      },
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
    });
    expect(visibility.listenerCount()).toBe(1);

    visibility.emit(false);
    visibility.emit(true);

    const result = await resultPromise;
    expect(result.status).toBe('authenticated');
    expect(opened[0]?.popup.closed).toBe(true);
    expect(visibility.listenerCount()).toBe(0);
    expect(claims).toHaveLength(1);
  });

  it('exchanges once when the posted callback lands while a claim is out', async () => {
    let resolveClaim: (response: Response) => void = () => {};
    const exchangedCodes: string[] = [];
    const visibility = createVisibilityEmitter();
    const { client, emitter, opened } = createLoginTestClient({
      visibilityEvents: visibility.visibilityEvents,
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/claim')) {
          return await new Promise<Response>((resolve) => {
            resolveClaim = resolve;
          });
        }
        if (request.url.endsWith('/v1/connect/auth/exchange')) {
          const body: unknown = await request.json();
          if (typeof body === 'object' && body !== null && 'code' in body && typeof body.code === 'string') {
            exchangedCodes.push(body.code);
          }
          return sessionResponse();
        }
        if (request.url.endsWith('/v1/connect/users/me')) {
          return jsonResponse({ error: 'nope' }, { status: 500 });
        }
        return loginIntentCreationResponse();
      },
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
    });

    // A claim goes out, and the callback arrives before it answers.
    visibility.emit(true);
    emitter.emit({ origin: connectOrigin, data: authCallbackMessage });
    resolveClaim(claimIssuedResponse());

    const result = await resultPromise;
    expect(result.status).toBe('authenticated');
    expect(exchangedCodes).toEqual(['connect_auth_code_login']);
  });

  it('resolves cancelled when the window closes and nothing completed', async () => {
    // Rare API answers 409 until the hosted login completes: a closed window
    // with nothing to claim is the person changing their mind.
    vi.useFakeTimers();
    try {
      const requestedPaths: string[] = [];
      const { client, opened } = createLoginTestClient({
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          requestedPaths.push(new URL(request.url).pathname);
          if (request.url.endsWith('/v1/connect/auth/claim')) return claimNotCompletedResponse();
          return loginIntentCreationResponse();
        },
      });

      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
      });
      const openedWindow = opened[0];
      if (openedWindow === undefined) throw new Error('expected a window');

      openedWindow.popup.closed = true;
      await vi.advanceTimersByTimeAsync(2000);

      await expect(resultPromise).resolves.toEqual({ status: 'cancelled' });
      expect(requestedPaths).toEqual(['/v1/connect/intents', '/v1/connect/auth/claim']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves expired when the claim reports the intent expired', async () => {
    vi.useFakeTimers();
    try {
      const { client, opened } = createLoginTestClient({
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.url.endsWith('/v1/connect/auth/claim')) {
            return jsonResponse({ error: 'Connect intent expired' }, { status: 410 });
          }
          return loginIntentCreationResponse();
        },
      });

      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
      });
      const openedWindow = opened[0];
      if (openedWindow === undefined) throw new Error('expected a window');

      openedWindow.popup.closed = true;
      await vi.advanceTimersByTimeAsync(2000);

      await expect(resultPromise).resolves.toEqual({ status: 'expired' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('auth.prepareLogin', () => {
  const connectOrigin = 'https://connect.superrare.test';

  it('opens the next login straight at the hosted page, with no round trip in the tap', async () => {
    const requestedPaths: string[] = [];
    const { client, emitter, opened } = createLoginTestClient({
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        requestedPaths.push(new URL(request.url).pathname);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/auth/claim')) return claimNotCompletedResponse();
        if (request.url.endsWith('/v1/connect/users/me')) {
          return jsonResponse({ error: 'nope' }, { status: 500 });
        }
        return loginIntentCreationResponse();
      },
    });

    const prepared = await client.auth.prepareLogin({ returnPath: '/auth/callback' });
    expect(prepared.intentId).toBe('connect_intent_login');
    expect(requestedPaths).toEqual(['/v1/connect/intents']);
    // Preparing again for the same params reuses the intent.
    await client.auth.prepareLogin({ returnPath: '/auth/callback' });
    expect(requestedPaths).toEqual(['/v1/connect/intents']);

    const resultPromise = client.auth.login({ returnPath: '/auth/callback' });
    // The window opened synchronously, already at the hosted page: no blank
    // page, no navigation, no second intent.
    expect(opened).toHaveLength(1);
    expect(opened[0]?.url).toBe(
      'https://connect.superrare.test/login?intentId=connect_intent_login&display=popup',
    );
    expect(opened[0]?.popup.replacedUrls).toEqual([]);

    emitter.emit({ origin: connectOrigin, data: authCallbackMessage });

    const result = await resultPromise;
    expect(result.status).toBe('authenticated');
    expect(requestedPaths).toEqual([
      '/v1/connect/intents',
      '/v1/connect/auth/exchange',
      '/v1/connect/users/me',
    ]);
  });

  it('is used once: the login after it creates its own intent', async () => {
    const { client, emitter, opened } = createLoginTestClient();

    await client.auth.prepareLogin();
    const first = client.auth.login();
    emitter.emit({ origin: connectOrigin, data: authCallbackMessage });
    await first;

    const second = client.auth.login();
    await vi.waitFor(() => {
      expect(opened[1]?.popup.replacedUrls).toHaveLength(1);
    });
    expect(opened[1]?.url).toBe('about:blank');
    emitter.emit({ origin: connectOrigin, data: authCallbackMessage });
    await second;
  });

  it('drops a prepared login whose params differ from the tap', async () => {
    const { client, emitter, opened } = createLoginTestClient();

    await client.auth.prepareLogin({ returnPath: '/one' });
    const resultPromise = client.auth.login({ returnPath: '/two' });
    await vi.waitFor(() => {
      expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
    });
    expect(opened[0]?.url).toBe('about:blank');

    emitter.emit({ origin: connectOrigin, data: authCallbackMessage });
    await resultPromise;
  });

  it('drops a prepared login whose intent is about to expire', async () => {
    const { client, emitter, opened } = createLoginTestClient({
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) {
          return jsonResponse({ error: 'nope' }, { status: 500 });
        }
        return jsonResponse({
          data: {
            intentId: 'connect_intent_login',
            url: 'https://connect.superrare.test/login?intentId=connect_intent_login',
            // Thirty seconds out: not worth opening a window on.
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
          },
        });
      },
    });

    await client.auth.prepareLogin();
    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
    });
    expect(opened[0]?.url).toBe('about:blank');

    emitter.emit({ origin: connectOrigin, data: authCallbackMessage });
    await resultPromise;
  });

  it('drops a prepared login after a logout', async () => {
    const { client, emitter, opened } = createLoginTestClient();

    await client.auth.prepareLogin();
    await client.auth.logout();
    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(opened[0]?.popup.replacedUrls).toHaveLength(1);
    });
    expect(opened[0]?.url).toBe('about:blank');

    emitter.emit({ origin: connectOrigin, data: authCallbackMessage });
    await resultPromise;
  });
});

describe('browser-delivered popup login', () => {
  const connectOrigin = 'https://connect.superrare.test';
  const browserOrigin = 'https://requester.test';
  const challenge = {
    type: 'superrare-connect:request-origin-challenge',
    intentId: 'connect_intent_login',
    nonce: 'fresh-popup-nonce',
  };
  const browserParams = { authDelivery: 'browser' } as const;
  const browserCallback = { ...authCallbackMessage, deliveryNonce: 'callback-delivery-nonce' };

  function harness(input: {
    echo?: string | false;
    unsupportedPopup?: boolean;
    onNavigate?: () => void;
    display?: 'popup' | 'redirect';
    initiatingOrigin?: string;
    defaultAdapters?: boolean;
    onExchange?: () => Promise<Response>;
    onProfile?: () => Promise<Response>;
    expiresAt?: string;
  } = {}) {
    const emitter = createMessageEmitter();
    const visibility = createVisibilityEmitter();
    const popup = createPopupStub();
    const responses: Array<{ message: unknown; targetOrigin: string }> = [];
    const source = {
      get closed() { return popup.closed; },
      close: popup.close,
      location: { replace(url: string): void { popup.location.replace(url); input.onNavigate?.(); } },
      postMessage(message: unknown, targetOrigin: string): void {
        responses.push({ message, targetOrigin });
      },
    };
    const requests: Request[] = [];
    const openedUrls: string[] = [];
    const browserListeners = new Set<(event: unknown) => void>();
    const open = (url: string): typeof popup | typeof source => {
      openedUrls.push(url);
      return input.unsupportedPopup ? popup : source;
    };
    if (input.defaultAdapters) {
      vi.stubGlobal('open', open);
      vi.stubGlobal('addEventListener', (_type: string, listener: (event: unknown) => void) => { browserListeners.add(listener); });
      vi.stubGlobal('removeEventListener', (_type: string, listener: (event: unknown) => void) => { browserListeners.delete(listener); });
    }
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test', createState: () => 'state_login', sessionStorage: createMemoryStorage(),
      display: input.display ?? 'popup', initiatingOrigin: input.initiatingOrigin,
      popup: input.defaultAdapters ? undefined : {
        open, messageEvents: emitter.messageEvents, visibilityEvents: visibility.visibilityEvents,
      },
      fetch: async (requestInput, init) => {
        const request = new Request(requestInput, init);
        requests.push(request);
        const path = new URL(request.url).pathname;
        if (path === '/v1/connect/auth/exchange') return input.onExchange?.() ?? sessionResponse();
        if (path === '/v1/connect/users/me') return input.onProfile?.() ?? jsonResponse({ error: 'No profile.' }, { status: 503 });
        if (path === '/v1/connect/auth/claim') return claimIssuedResponse();
        return jsonResponse({ data: {
          intentId: 'connect_intent_login', expiresAt: input.expiresAt ?? futureExpiry(),
          url: `${connectOrigin}/login?intentId=connect_intent_login`,
          ...(input.echo === false ? {} : { authDelivery: input.echo ?? 'browser' }),
        } });
      },
    });
    const emit = (data: unknown, event: Partial<EmittedMessage> = {}): void => {
      const message = { origin: connectOrigin, source, data, ...event };
      if (input.defaultAdapters) browserListeners.forEach((listener) => listener(message));
      else emitter.emit(message);
    };
    return {
      client, popup, source, emitter, visibility, responses, requests, openedUrls, emit,
      paths: () => requests.map((request) => new URL(request.url).pathname),
      navigated: async (): Promise<void> => { await vi.waitFor(() => { expect(popup.replacedUrls).toHaveLength(1); }); },
    };
  }

  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each(['new', 'prepared'] as const)('registers the %s watcher before navigation, then exchanges with the original PKCE verifier', async (mode) => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness({ onNavigate: () => {
      expect(h.responses).toEqual([]);
      h.emit(challenge);
      h.emit(browserCallback);
    } });
    if (mode === 'prepared') {
      await h.client.auth.prepareLogin(browserParams);
      await h.client.auth.prepareLogin(browserParams);
    }
    await expect(h.client.auth.login(browserParams)).resolves.toMatchObject({ status: 'authenticated' });
    expect(h.openedUrls).toEqual(['about:blank']);
    expect(h.popup.replacedUrls).toHaveLength(1);
    expect(h.paths().filter((path) => path === '/v1/connect/intents')).toHaveLength(1);
    const creation = h.requests.find((request) => new URL(request.url).pathname === '/v1/connect/intents');
    const exchange = h.requests.find((request) => new URL(request.url).pathname === '/v1/connect/auth/exchange');
    if (creation === undefined || exchange === undefined) throw new Error('Login requests missing.');
    const creationBody: unknown = await creation.json();
    expect(creationBody).toMatchObject({
      action: { type: 'login' }, authDelivery: 'browser', initiatingOrigin: browserOrigin,
      pkce: { codeChallengeMethod: 'S256' },
    });
    const created = loginIntentBodySchema.parse(creationBody);
    const exchanged = codeVerifierBodySchema.parse(await exchange.json());
    expect(await s256(exchanged.codeVerifier)).toBe(created.pkce.codeChallenge);
    expect(h.responses).toEqual([{ message: {
      type: 'superrare-connect:request-origin-response', intentId: challenge.intentId, nonce: challenge.nonce,
    }, targetOrigin: connectOrigin }, { message: {
      type: 'superrare-connect:auth-delivery-result', intentId: challenge.intentId,
      deliveryNonce: browserCallback.deliveryNonce, status: 'authenticated',
    }, targetOrigin: connectOrigin }]);
    expect(h.client.auth.getSession()?.sessionId).toBe('connect_session_login');
    expect(h.popup.closed).toBe(false);
    expect(h.paths()).not.toContain('/v1/connect/auth/claim');
  });

  it('authenticates through the default window.open and event.source adapters', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness({ defaultAdapters: true, onNavigate: () => {
      h.emit(challenge, { source: {} });
      h.emit(browserCallback, { source: {} });
      expect(h.responses).toEqual([]);
      h.emit(challenge);
      h.emit(browserCallback);
    } });
    await expect(h.client.auth.login(browserParams)).resolves.toMatchObject({ status: 'authenticated' });
    expect(h.openedUrls).toEqual(['about:blank']);
    expect(h.popup.replacedUrls).toHaveLength(1);
    expect(h.responses.at(-1)).toEqual({ message: {
      type: 'superrare-connect:auth-delivery-result', intentId: challenge.intentId,
      deliveryNonce: browserCallback.deliveryNonce, status: 'authenticated',
    }, targetOrigin: connectOrigin });
    expect(h.popup.closed).toBe(false);
  });

  it('acknowledges only a committed session before starting the profile lookup and leaves closing to hosted Connect', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    let releaseExchange: (response: Response) => void = () => {};
    let releaseProfile: (response: Response) => void = () => {};
    const h = harness({
      onExchange: () => new Promise<Response>((resolve) => { releaseExchange = resolve; }),
      onProfile: () => {
        expect(h.client.auth.getSession()?.sessionId).toBe('connect_session_login');
        expect(h.responses.at(-1)).toEqual({ message: {
          type: 'superrare-connect:auth-delivery-result', intentId: challenge.intentId,
          deliveryNonce: browserCallback.deliveryNonce, status: 'authenticated',
        }, targetOrigin: connectOrigin });
        return new Promise<Response>((resolve) => { releaseProfile = resolve; });
      },
    });
    const pending = h.client.auth.login(browserParams);
    await h.navigated();
    h.emit(challenge);
    h.emit(browserCallback);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.responses.map((response) => response.message)).toEqual([{
      type: 'superrare-connect:request-origin-response', intentId: challenge.intentId, nonce: challenge.nonce,
    }]);
    expect(h.client.auth.getSession()).toBeUndefined();
    releaseExchange(sessionResponse());
    await vi.waitFor(() => { expect(h.paths()).toContain('/v1/connect/users/me'); });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.popup.closed).toBe(false);
    releaseProfile(jsonResponse({ error: 'No profile.' }, { status: 503 }));
    await expect(pending).resolves.toMatchObject({ status: 'authenticated' });
    expect(h.popup.closed).toBe(false);
  });

  it.each(['exchange rejection', 'abandoned commit'] as const)('reports failed delivery rather than authenticated after %s', async (failure) => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    let releaseExchange: () => void = () => {};
    const h = harness({ onExchange: async () => {
      await new Promise<void>((resolve) => { releaseExchange = resolve; });
      if (failure === 'exchange rejection') throw new Error('Exchange unavailable.');
      return sessionResponse();
    } });
    const pending = h.client.auth.login(browserParams);
    const outcome = failure === 'exchange rejection'
      ? expect(pending).rejects.toThrow('Exchange unavailable.')
      : expect(pending).resolves.toEqual({ status: 'cancelled' });
    await h.navigated();
    h.emit(challenge);
    h.emit(browserCallback);
    await vi.advanceTimersByTimeAsync(0);
    if (failure === 'abandoned commit') await h.client.auth.logout();
    releaseExchange();
    await outcome;
    expect(h.responses.at(-1)).toEqual({ message: {
      type: 'superrare-connect:auth-delivery-result', intentId: challenge.intentId,
      deliveryNonce: browserCallback.deliveryNonce, status: 'failed',
    }, targetOrigin: connectOrigin });
    expect(h.client.auth.getSession()).toBeUndefined();
    expect(h.paths()).not.toContain('/v1/connect/users/me');
  });

  it('rejects a hosted terminal failure promptly without a handshake and ignores foreign controls', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const pending = h.client.auth.login(browserParams);
    const rejection = expect(pending).rejects.toBeInstanceOf(ConnectBrowserLoginError);
    await h.navigated();
    const failure = { type: 'superrare-connect:browser-login-failed', intentId: challenge.intentId, reason: 'handshake-timeout' };
    h.emit(failure, { source: {} });
    h.emit(failure, { origin: 'https://evil.test' });
    h.emit({ ...failure, intentId: 'another-intent' });
    h.emit({ ...failure, reason: 'unknown' });
    expect(h.popup.closed).toBe(false);
    h.emit(failure);
    await rejection;
    await expect(pending).rejects.toMatchObject({ code: 'browser_login_failed', reason: 'handshake-timeout' });
    h.emit(challenge);
    h.emit(browserCallback);
    expect(h.client.auth.getSession()).toBeUndefined();
    expect(h.paths()).toEqual(['/v1/connect/intents']);
  });

  it('abandons an in-flight exchange when the captured hosted window reports terminal failure', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    let releaseExchange: (response: Response) => void = () => {};
    const h = harness({ onExchange: () => new Promise<Response>((resolve) => { releaseExchange = resolve; }) });
    const pending = h.client.auth.login(browserParams);
    const rejection = expect(pending).rejects.toMatchObject({ code: 'browser_login_failed', reason: 'requester-unavailable' });
    await h.navigated();
    h.emit(challenge);
    h.emit(browserCallback);
    await vi.advanceTimersByTimeAsync(0);
    h.emit({ type: 'superrare-connect:browser-login-failed', intentId: challenge.intentId, reason: 'requester-unavailable' });
    await rejection;
    releaseExchange(sessionResponse());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.client.auth.getSession()).toBeUndefined();
    expect(h.paths()).not.toContain('/v1/connect/users/me');
    expect(h.responses.at(-1)).toEqual({ message: {
      type: 'superrare-connect:auth-delivery-result', intentId: challenge.intentId,
      deliveryNonce: browserCallback.deliveryNonce, status: 'failed',
    }, targetOrigin: connectOrigin });
  });

  it('ignores malformed browser delivery nonces before exchanging a valid delivery', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const pending = h.client.auth.login(browserParams);
    await h.navigated();
    h.emit(challenge);
    h.emit(authCallbackMessage);
    h.emit({ ...browserCallback, deliveryNonce: '' });
    h.emit({ ...browserCallback, deliveryNonce: 'x'.repeat(129) });
    expect(h.paths()).not.toContain('/v1/connect/auth/exchange');
    h.emit(browserCallback);
    await expect(pending).resolves.toMatchObject({ status: 'authenticated' });
  });

  it('accepts a queued callback during the single closed-popup grace interval without claiming', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const pending = h.client.auth.login(browserParams);
    await h.navigated();
    h.emit(challenge);
    h.popup.close();
    await vi.advanceTimersByTimeAsync(2000);
    h.emit(browserCallback);
    await expect(pending).resolves.toMatchObject({ status: 'authenticated' });
    expect(h.paths()).not.toContain('/v1/connect/auth/claim');
  });

  it('expires a browser login at the intent deadline without claiming', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness({ expiresAt: new Date(Date.now() + 4000).toISOString() });
    const pending = h.client.auth.login(browserParams);
    await h.navigated();
    h.visibility.emit(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.popup.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toEqual({ status: 'expired' });
    h.emit(challenge);
    h.emit(browserCallback);
    expect(h.client.auth.getSession()).toBeUndefined();
    expect(h.paths()).toEqual(['/v1/connect/intents']);
  });

  it.each([browserOrigin, 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000'])('accepts an exact initiatingOrigin at %s', async (origin) => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin });
    const h = harness({ initiatingOrigin: origin, onNavigate: () => {
      h.emit(challenge);
      h.emit(browserCallback);
    } });
    await expect(h.client.auth.login({ ...browserParams, initiatingOrigin: origin })).resolves.toMatchObject({ status: 'authenticated' });
    const creation = h.requests.find((request) => new URL(request.url).pathname === '/v1/connect/intents');
    if (creation === undefined) throw new Error('Missing creation request.');
    expect(await creation.json()).toMatchObject({ initiatingOrigin: origin, authDelivery: 'browser' });
  });

  it('binds both challenge and callback to the exact popup, origin, and intent', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const pending = h.client.auth.login(browserParams);
    await h.navigated();
    h.emit(challenge, { source: {} });
    h.emit(challenge, { origin: 'https://evil.test' });
    h.emit({ ...challenge, intentId: 'other-intent' });
    h.emit({ ...challenge, nonce: 'x'.repeat(129) });
    expect(h.responses).toEqual([]);
    expect(h.paths()).not.toContain('/v1/connect/auth/exchange');
    h.emit(challenge);
    h.emit(browserCallback, { source: {} });
    h.emit(browserCallback, { source: undefined });
    h.emit(browserCallback, { origin: 'https://evil.test' });
    h.emit({ ...browserCallback, intentId: 'other-intent' });
    expect(h.paths()).not.toContain('/v1/connect/auth/exchange');
    h.emit(browserCallback);
    await expect(pending).resolves.toMatchObject({ status: 'authenticated' });
  });

  it('does not reuse handshake confirmation for the next watcher', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const first = h.client.auth.login(browserParams);
    await h.navigated();
    h.emit(challenge);
    h.emit(browserCallback);
    await first;
    const second = h.client.auth.login(browserParams);
    const rejection = expect(second).rejects.toBeInstanceOf(ConnectBrowserLoginError);
    await vi.waitFor(() => { expect(h.popup.replacedUrls).toHaveLength(2); });
    h.emit(browserCallback);
    await rejection;
    await expect(second).rejects.toMatchObject({ code: 'browser_handshake_required' });
    expect(h.paths().filter((path) => path === '/v1/connect/auth/exchange')).toHaveLength(1);
  });

  it('still rejects a mismatched callback state after the handshake', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const pending = h.client.auth.login(browserParams);
    const rejection = expect(pending).rejects.toMatchObject({ code: 'state_mismatch' });
    await h.navigated();
    h.emit(challenge);
    h.emit({ ...browserCallback, state: 'other-state' });
    await rejection;
    expect(h.paths()).not.toContain('/v1/connect/auth/exchange');
    expect(h.client.auth.getSession()).toBeUndefined();
  });

  it('never claims on visibility or popup dismissal even when a claim could authenticate', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const pending = h.client.auth.login(browserParams);
    await h.navigated();
    h.visibility.emit(true);
    h.popup.close();
    await vi.advanceTimersByTimeAsync(4000);
    await expect(pending).resolves.toEqual({ status: 'cancelled' });
    h.emit(challenge);
    h.emit(browserCallback);
    expect(h.paths()).not.toContain('/v1/connect/auth/claim');
    expect(h.paths()).not.toContain('/v1/connect/auth/exchange');
    expect(h.client.auth.getSession()).toBeUndefined();
  });

  it.each(['login', 'prepareLogin'] as const)('rejects an old API without a mode echo before %s can navigate', async (operation) => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness({ echo: false });
    await expect(h.client.auth[operation](browserParams)).rejects.toThrow('does not support browser auth delivery');
    expect(h.popup.replacedUrls).toEqual([]);
    expect(h.paths()).toEqual(['/v1/connect/intents']);
    if (operation === 'login') expect(h.popup.closed).toBe(true);
    else expect(h.openedUrls).toEqual([]);
  });

  it('refuses a legacy popup adapter without postMessage before navigating', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness({ unsupportedPopup: true });
    await expect(h.client.auth.login(browserParams)).rejects.toThrow('callable postMessage');
    expect(h.popup.replacedUrls).toEqual([]);
    expect(h.popup.closed).toBe(true);
    expect(h.requests).toEqual([]);
    expect(h.paths()).not.toContain('/v1/connect/auth/claim');
  });

  it('does not consume a prepared browser intent when the opened window lacks postMessage', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const options = { unsupportedPopup: true, onNavigate: () => { h.emit(challenge); h.emit(browserCallback); } };
    const h = harness(options);
    await h.client.auth.prepareLogin(browserParams);
    await expect(h.client.auth.login(browserParams)).rejects.toThrow('callable postMessage');
    expect(h.popup.closed).toBe(true);
    h.popup.closed = false;
    options.unsupportedPopup = false;
    await expect(h.client.auth.login(browserParams)).resolves.toMatchObject({ status: 'authenticated' });
    expect(h.paths().filter((path) => path === '/v1/connect/intents')).toHaveLength(1);
  });

  it.each(['login', 'prepareLogin'] as const)('rejects redirect display for %s before creating an intent', async (operation) => {
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness({ display: 'redirect' });
    await expect(h.client.auth[operation](browserParams)).rejects.toThrow("requires display: 'embed' or 'popup'");
    expect(h.requests).toEqual([]);
    expect(h.openedUrls).toEqual([]);
  });

  it('does not exchange a browser pending record through the legacy redirect callback handler', async () => {
    vi.stubGlobal('sessionStorage', undefined);
    const storage = createMemoryStorage();
    storage.setItem(`${credentialStorageKey}:redirect-login`, JSON.stringify({
      intentId: authCallbackMessage.intentId, state: authCallbackMessage.state,
      expiresAt: futureExpiry(), codeVerifier: 'x'.repeat(43), authDelivery: 'browser',
    }));
    const requests: Request[] = [];
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test', display: 'redirect', sessionStorage: storage,
      fetch: async (input, init) => { requests.push(new Request(input, init)); return sessionResponse(); },
    });
    await expect(client.auth.handleRedirectCallback(new URLSearchParams({
      intentId: authCallbackMessage.intentId, state: authCallbackMessage.state, code: authCallbackMessage.code,
    }))).rejects.toMatchObject({ code: 'auth_delivery_mismatch' });
    expect(requests).toEqual([]);
    expect(client.auth.getSession()).toBeUndefined();
  });

  it.each(['parameter', 'option', 'missing browser', 'insecure browser'] as const)('refuses a fabricated origin from %s before creating an intent', async (kind) => {
    vi.stubGlobal('location', kind === 'missing browser' ? undefined : {
      origin: kind === 'insecure browser' ? 'http://requester.test' : browserOrigin,
    });
    const h = harness(kind === 'option' ? { initiatingOrigin: 'https://forged.test' } : {});
    await expect(h.client.auth.login({
      ...browserParams, ...(kind === 'parameter' ? { initiatingOrigin: 'https://forged.test' } : {}),
    })).rejects.toThrow(kind === 'parameter' || kind === 'option' ? 'must match' : 'actual browser location origin');
    expect(h.requests).toEqual([]);
    expect(h.openedUrls).toEqual([]);
  });

  it.each(['legacy to browser', 'browser to legacy'] as const)('does not reuse a prepared intent across %s mode changes', async (direction) => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    await h.client.auth.prepareLogin(direction === 'legacy to browser' ? {} : browserParams);
    const pending = h.client.auth.login(direction === 'legacy to browser' ? browserParams : {});
    await h.navigated();
    expect(h.paths().filter((path) => path === '/v1/connect/intents')).toHaveLength(2);
    if (direction === 'legacy to browser') h.emit(challenge);
    h.emit(direction === 'legacy to browser' ? browserCallback : authCallbackMessage);
    await expect(pending).resolves.toMatchObject({ status: 'authenticated' });
  });

  it('rejects a concurrent mode change instead of joining a different delivery mode', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { origin: browserOrigin });
    const h = harness();
    const pending = h.client.auth.login(browserParams);
    await expect(h.client.auth.login()).rejects.toThrow('different auth delivery mode');
    await h.navigated();
    h.emit(challenge);
    h.emit(browserCallback);
    await expect(pending).resolves.toMatchObject({ status: 'authenticated' });
    expect(h.openedUrls).toHaveLength(1);
  });
});

describe('auth.login', () => {
  it('exchanges the posted callback, stores the session, and resolves with the user', async () => {
    const codeChallenges: string[] = [];
    const codeVerifiers: string[] = [];
    const storage = createMemoryStorage();
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const requestedPaths: string[] = [];
    const sessionChanges: Array<string | undefined> = [];
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        requestedPaths.push(new URL(request.url).pathname);
        if (request.url.endsWith('/v1/connect/intents')) {
          codeChallenges.push(loginIntentBodySchema.parse(await request.clone().json()).pkce.codeChallenge);
        }

        if (request.url.endsWith('/v1/connect/auth/exchange')) {
          const body: unknown = await request.json();
          expect(body).toEqual({
            intentId: 'connect_intent_login',
            state: 'state_login',
            code: 'connect_auth_code_login',
            codeVerifier: expect.any(String),
          });
          codeVerifiers.push(codeVerifierBodySchema.parse(body).codeVerifier);
          return sessionResponse();
        }

        if (request.url.endsWith('/v1/connect/users/me')) {
          expect(request.headers.get('Authorization')).toBe('Bearer connect_session_login');
          return jsonResponse({
            data: {
              address: '0x0000000000000000000000000000000000000009',
              username: 'collector',
              fullName: 'Collector One',
              avatarUri: null,
            },
          });
        }

        return loginIntentCreationResponse();
      },
      sessionStorage: storage,
    });
    client.auth.onChange((session) => {
      sessionChanges.push(session?.sessionId);
    });

    const resultPromise = client.auth.login({ returnPath: '/auth/callback' });
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    expect(popup.replacedUrls).toEqual([
      'https://connect.superrare.test/login?intentId=connect_intent_login&display=popup',
    ]);

    // Foreign-origin and unrelated messages are ignored.
    emitter.emit({
      origin: 'https://evil.test',
      data: {
        type: 'superrare-connect:auth-callback',
        intentId: 'connect_intent_login',
        state: 'state_login',
        code: 'stolen',
      },
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: { type: 'other' } });

    emitter.emit({
      origin: 'https://connect.superrare.test',
      data: {
        type: 'superrare-connect:auth-callback',
        intentId: 'connect_intent_login',
        state: 'state_login',
        code: 'connect_auth_code_login',
      },
    });

    const result = await resultPromise;
    expect(result.status).toBe('authenticated');
    if (result.status !== 'authenticated') throw new Error('unreachable');
    expect(result.session.sessionId).toBe('connect_session_login');
    expect(result.session.address).toBe('0x0000000000000000000000000000000000000009');
    expect(result.user?.username).toBe('collector');
    expect(popup.closed).toBe(true);
    expect(emitter.listenerCount()).toBe(0);
    expect(client.auth.getSession()?.sessionId).toBe('connect_session_login');
    expect(sessionChanges).toEqual(['connect_session_login']);
    expect(requestedPaths).toEqual([
      '/v1/connect/intents',
      '/v1/connect/auth/exchange',
      '/v1/connect/users/me',
    ]);
    const [codeVerifier] = codeVerifiers;
    if (codeVerifier === undefined) throw new Error('expected an exchange');
    expect(codeChallenges).toEqual([await s256(codeVerifier)]);
  });

  it('still resolves authenticated when the profile lookup fails', async () => {
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);

        if (request.url.endsWith('/v1/connect/auth/exchange')) {
          return sessionResponse();
        }

        if (request.url.endsWith('/v1/connect/users/me')) {
          return jsonResponse({ error: 'boom' }, { status: 500 });
        }

        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({
      origin: 'https://connect.superrare.test',
      data: {
        type: 'superrare-connect:auth-callback',
        intentId: 'connect_intent_login',
        state: 'state_login',
        code: 'connect_auth_code_login',
      },
    });

    const result = await resultPromise;
    expect(result).toMatchObject({ status: 'authenticated', user: undefined });
  });

  it('resolves cancelled when the popup is closed before completing', async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const popup = createPopupStub();
      const emitter = createMessageEmitter();
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: { open: () => popup, messageEvents: emitter.messageEvents },
        fetch: async () => loginIntentCreationResponse(),
        sessionStorage: storage,
      });

      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(popup.replacedUrls).toHaveLength(1);
      });
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(2000);

      await expect(resultPromise).resolves.toEqual({ status: 'cancelled' });
      expect(emitter.listenerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves expired once the login intent deadline passes with no callback', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));
    try {
      const popup = createPopupStub();
      const emitter = createMessageEmitter();
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: { open: () => popup, messageEvents: emitter.messageEvents },
        fetch: async () => jsonResponse({
          data: {
            intentId: 'connect_intent_login',
            url: 'https://connect.superrare.test/login?intentId=connect_intent_login',
            // Four seconds out, so the watcher's 2s poll passes it.
            expiresAt: '2026-06-01T00:00:04.000Z',
          },
        }),
        sessionStorage: createMemoryStorage(),
      });

      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(popup.replacedUrls).toHaveLength(1);
      });
      // No callback ever arrives; the deadline passes and the watcher closes.
      await vi.advanceTimersByTimeAsync(6000);

      await expect(resultPromise).resolves.toEqual({ status: 'expired' });
      expect(popup.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects and closes the popup when the callback does not match the pending auth', async () => {
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async () => loginIntentCreationResponse(),
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({
      origin: 'https://connect.superrare.test',
      data: {
        type: 'superrare-connect:auth-callback',
        intentId: 'connect_intent_login',
        state: 'state_other',
        code: 'connect_auth_code_login',
      },
    });

    await expect(resultPromise).rejects.toMatchObject({ code: 'state_mismatch' });
    expect(popup.closed).toBe(true);
    expect(emitter.listenerCount()).toBe(0);
  });

  it('throws when the window cannot be opened, before creating an intent', async () => {
    // There is no same-page fallback: a blocked window fails the login with a
    // typed error, and no intent has been created yet.
    const emitter = createMessageEmitter();
    const fetchImplementation = vi.fn(async () => loginIntentCreationResponse());
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => null, messageEvents: emitter.messageEvents },
      fetch: fetchImplementation,
      sessionStorage: createMemoryStorage(),
    });

    await expect(client.auth.login()).rejects.toBeInstanceOf(ConnectPopupBlockedError);
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(emitter.listenerCount()).toBe(0);
  });

  it('refuses to start without a message-event source', async () => {
    // Without one the hosted page's callback could never be received, so the
    // login could never complete. Node has no window message events and this
    // client supplies none.
    const fetchImplementation = vi.fn(async () => loginIntentCreationResponse());
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => createPopupStub() },
      fetch: fetchImplementation,
      sessionStorage: createMemoryStorage(),
    });

    await expect(client.auth.login()).rejects.toThrow('no message-event source');
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it('surfaces an exchange failure as a rejection', async () => {
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) {
          return jsonResponse({ error: 'invalid connect auth exchange' }, { status: 401 });
        }
        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });

    await expect(resultPromise).rejects.toMatchObject({
      name: 'SuperRareConnectApiError',
      status: 401,
      path: '/v1/connect/auth/exchange',
    } satisfies Partial<SuperRareConnectApiError>);
    expect(client.auth.getSession()).toBeUndefined();
  });

  it('completes with browser storage disabled by verifying the callback against its own pending record', async () => {
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
        return loginIntentCreationResponse();
      },
      sessionStorage: false,
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });

    await expect(resultPromise).resolves.toMatchObject({
      status: 'authenticated',
      session: { sessionId: 'connect_session_login' },
    });
    expect(client.auth.getSession()?.sessionId).toBe('connect_session_login');
  });

  it('joins the login already in flight instead of starting a second one', async () => {
    // The SDK holds a single session, so two concurrent logins could only
    // race for the same slot. A second call joins the first.
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const openedTargets: string[] = [];
    let intentRequests = 0;
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: {
        open: (_url, target) => {
          openedTargets.push(target);
          return popup;
        },
        messageEvents: emitter.messageEvents,
      },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
        intentRequests += 1;
        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const firstPromise = client.auth.login();
    // The deprecated alias is the same call, so it joins rather than racing.
    const secondPromise = client.auth.loginWithPopup();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });

    // One window, one intent — the second call opened nothing.
    expect(openedTargets).toHaveLength(1);
    expect(intentRequests).toBe(1);

    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
    expect(firstResult).toMatchObject({ status: 'authenticated' });
    expect(secondResult).toBe(firstResult);
  });

  it('releases the in-flight login once it settles', async () => {
    vi.useFakeTimers();
    try {
      const emitter = createMessageEmitter();
      const popups: Array<ReturnType<typeof createPopupStub>> = [];
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: {
          open: () => {
            const openedPopup = createPopupStub();
            popups.push(openedPopup);
            return openedPopup;
          },
          messageEvents: emitter.messageEvents,
        },
        fetch: async () => loginIntentCreationResponse(),
        sessionStorage: createMemoryStorage(),
      });

      const closePopupAt = (index: number): void => {
        const openedPopup = popups[index];
        if (openedPopup === undefined) {
          throw new Error(`expected a popup at index ${index}`);
        }
        openedPopup.closed = true;
      };

      const firstPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(popups).toHaveLength(1);
      });
      closePopupAt(0);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(firstPromise).resolves.toEqual({ status: 'cancelled' });

      // The lock is gone: a later login starts its own window.
      const secondPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(popups).toHaveLength(2);
      });
      closePopupAt(1);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(secondPromise).resolves.toEqual({ status: 'cancelled' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels when the popup is closed while the intent is still being created', async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const popup = createPopupStub();
      const emitter = createMessageEmitter();
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: { open: () => popup, messageEvents: emitter.messageEvents },
        // The intent request never settles: nothing else can end this login.
        fetch: async () => await new Promise<Response>(() => {}),
        sessionStorage: storage,
      });

      const resultPromise = client.auth.login();
      await vi.advanceTimersByTimeAsync(0);
      // Closed before the login watcher exists — the gap this covers.
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(2000);

      await expect(resultPromise).resolves.toEqual({ status: 'cancelled' });
      expect(popup.replacedUrls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards an abort signal to every request the caller waits on', async () => {
    // The timeouts are only real if the signal actually reaches fetch.
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const signalsByPath = new Map<string, AbortSignal | null | undefined>();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        signalsByPath.set(new URL(request.url).pathname, init?.signal);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) {
          return jsonResponse({
            data: {
              address: '0x0000000000000000000000000000000000000009',
              username: 'collector',
              fullName: null,
              avatarUri: null,
            },
          });
        }

        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
    await expect(resultPromise).resolves.toMatchObject({ status: 'authenticated' });

    for (const path of [
      '/v1/connect/intents',
      '/v1/connect/auth/exchange',
      '/v1/connect/users/me',
    ]) {
      expect(signalsByPath.get(path)).toBeInstanceOf(AbortSignal);
    }
  });

  it('times out a completion the backend never answers', async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const popup = createPopupStub();
      const emitter = createMessageEmitter();
      const sessionChanges: Array<string | undefined> = [];
      let releaseExchange: (() => void) | undefined;
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: { open: () => popup, messageEvents: emitter.messageEvents },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.url.endsWith('/v1/connect/auth/exchange')) {
            await new Promise<void>((resolve) => {
              releaseExchange = resolve;
            });
            return sessionResponse();
          }

          return loginIntentCreationResponse();
        },
        sessionStorage: storage,
      });
      client.auth.onChange((session) => {
        sessionChanges.push(session?.sessionId);
      });

      const resultPromise = client.auth.login();
      // Capture the outcome now: the rejection lands while the test is still
      // advancing timers, and an unobserved rejection is reported as an
      // unhandled error. Real callers await the call immediately.
      const outcome = resultPromise.catch((error: unknown) => error);
      // Not vi.waitFor: its polling advances the faked clock this test drives
      // by hand. The PKCE digest settles on a real turn of the event loop.
      while (popup.replacedUrls.length === 0) {
        await new Promise((resolve) => { realSetTimeout(resolve, 1); });
      }

      emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
      await vi.advanceTimersByTimeAsync(0);
      expect(releaseExchange).toBeDefined();

      // The hosted window already closed itself, so only the clock can end
      // this: without it the caller would wait forever.
      await vi.advanceTimersByTimeAsync(21_000);
      await expect(outcome).resolves.toMatchObject({
        message: 'Timed out completing the Connect login.',
      });

      // A response that lands after the timeout must not write a session.
      releaseExchange?.();
      await vi.advanceTimersByTimeAsync(100);
      expect(client.auth.getSession()).toBeUndefined();
      expect(sessionChanges).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a stale exchange when the session changed while it was in flight', async () => {
    const storage = createMemoryStorage();
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    let releaseExchange: (() => void) | undefined;
    const sessionChanges: Array<string | undefined> = [];
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) {
          await new Promise<void>((resolve) => {
            releaseExchange = resolve;
          });
          return sessionResponse();
        }
        return loginIntentCreationResponse();
      },
      sessionStorage: storage,
    });
    client.auth.onChange((session) => {
      sessionChanges.push(session?.sessionId);
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
    await vi.waitFor(() => {
      expect(releaseExchange).toBeDefined();
    });

    // The user logs out while the exchange is still pending.
    await client.auth.logout();
    releaseExchange?.();

    await expect(resultPromise).resolves.toEqual({ status: 'cancelled' });
    expect(client.auth.getSession()).toBeUndefined();
    expect(sessionChanges).toEqual([undefined]);
  });

  it('does not let one client instance suppress another client\'s in-flight exchange', async () => {
    // Two clients with independent session storage are independent sessions; a
    // logout on one must not drop a login committing on the other.
    let releaseExchangeB: (() => void) | undefined;
    const emitterB = createMessageEmitter();
    const popupB = createPopupStub();
    const buildClient = (
      key: string,
      storage: ConnectSessionStorage,
      hangExchange: boolean,
    ): ReturnType<typeof createSuperRareClient> =>
      createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: { open: () => popupB, messageEvents: emitterB.messageEvents },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.url.endsWith('/v1/connect/auth/exchange')) {
            if (hangExchange) {
              await new Promise<void>((resolve) => {
                releaseExchangeB = resolve;
              });
            }
            return sessionResponse();
          }
          if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
          return loginIntentCreationResponse();
        },
        sessionStorageKey: key,
        sessionStorage: storage,
      });

    const clientA = buildClient('sr.a', createMemoryStorage(), false);
    const clientB = buildClient('sr.b', createMemoryStorage(), true);

    // B's login has its callback and the exchange is in flight, hung.
    const bPromise = clientB.auth.login();
    await vi.waitFor(() => {
      expect(popupB.replacedUrls).toHaveLength(1);
    });
    emitterB.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
    await vi.waitFor(() => {
      expect(releaseExchangeB).toBeDefined();
    });

    // A clears its own session — moving A's generation, not B's.
    await clientA.auth.logout();

    // B's exchange finally resolves: it must still commit B's session.
    releaseExchangeB?.();
    await expect(bPromise).resolves.toMatchObject({
      status: 'authenticated',
      session: { sessionId: 'connect_session_login' },
    });
    expect(clientB.auth.getSession()?.sessionId).toBe('connect_session_login');
  });

  it('delivers and unsubscribes through the default browser message adapter', async () => {
    // Every other popup test injects a fake messageEvents; this one exercises
    // the real globalThis.addEventListener/removeEventListener adapter.
    const listeners = new Map<string, (event: unknown) => void>();
    const addEventListener = vi.fn((type: string, handler: (event: unknown) => void) => {
      listeners.set(type, handler);
    });
    const removeEventListener = vi.fn((type: string) => {
      listeners.delete(type);
    });
    vi.stubGlobal('addEventListener', addEventListener);
    vi.stubGlobal('removeEventListener', removeEventListener);
    try {
      const popup = createPopupStub();
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        // No messageEvents override → the default browser adapter is used.
        popup: { open: () => popup },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
          if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
          if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
          return loginIntentCreationResponse();
        },
        sessionStorage: createMemoryStorage(),
      });

      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(listeners.has('message')).toBe(true);
      });

      // Deliver a message the way the browser would, through the adapter.
      listeners.get('message')?.({
        origin: 'https://connect.superrare.test',
        data: authCallbackMessage,
      });

      await expect(resultPromise).resolves.toMatchObject({ status: 'authenticated' });
      // The adapter unsubscribed its own listener on settle.
      expect(removeEventListener).toHaveBeenCalledWith('message', expect.any(Function));
      expect(listeners.has('message')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not time out a committed login when the profile lookup is slow', async () => {
    // The central invariant of the redesign: once the session is committed the
    // completion deadline stops applying, so a slow (not failed) /users/me
    // cannot turn a succeeded login into a timeout rejection.
    vi.useFakeTimers();
    try {
      const popup = createPopupStub();
      const emitter = createMessageEmitter();
      let releaseProfile: (() => void) | undefined;
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: { open: () => popup, messageEvents: emitter.messageEvents },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
          if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
          if (request.url.endsWith('/v1/connect/users/me')) {
            await new Promise<void>((resolve) => {
              releaseProfile = resolve;
            });
            return jsonResponse({
              data: {
                address: '0x0000000000000000000000000000000000000009',
                username: 'collector',
                fullName: null,
                avatarUri: null,
              },
            });
          }
          return loginIntentCreationResponse();
        },
        sessionStorage: createMemoryStorage(),
      });

      const resultPromise = client.auth.login();
      let settledStatus: string | undefined;
      void resultPromise.then((result) => {
        settledStatus = result.status;
      });

      await vi.waitFor(() => {
        expect(popup.replacedUrls).toHaveLength(1);
      });
      emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
      // Let the exchange resolve and commit; the profile lookup then hangs.
      await vi.waitFor(() => {
        expect(releaseProfile).toBeDefined();
      });
      // The session is committed even though the promise has not resolved yet.
      expect(client.auth.getSession()?.sessionId).toBe('connect_session_login');

      // Well past the 20s completion deadline — a committed login must NOT be
      // timed out. If the `!committed` guard regressed, this would reject.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(settledStatus).toBeUndefined();

      releaseProfile?.();
      await expect(resultPromise).resolves.toMatchObject({
        status: 'authenticated',
        user: { username: 'collector' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles even if closing the popup throws while finishing the login', async () => {
    // An integrator-supplied window whose close() throws must not leave the
    // login promise pending forever (which would also wedge the serialization
    // lock).
    const emitter = createMessageEmitter();
    const popup: ConnectPopupWindow = {
      closed: false,
      close(): void {
        throw new Error('window already gone');
      },
      location: {
        replace(): void {},
      },
    };
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(emitter.listenerCount()).toBe(1);
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });

    await expect(resultPromise).resolves.toMatchObject({ status: 'authenticated' });
  });

  it('exchanges an in-hand callback even when the intent expiry is behind the client clock', async () => {
    // Client clock ahead of the server: the intent's expiresAt is already in
    // the past locally, but a callback in hand must still be exchanged — the
    // server, not the client clock, decides expiry. (Regression: the handler
    // used to discard the callback as `expired`.)
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const exchangeRequests: string[] = [];
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) {
          exchangeRequests.push(request.url);
          return sessionResponse();
        }
        if (request.url.endsWith('/v1/connect/users/me')) return jsonResponse({ error: 'nope' }, { status: 500 });
        return jsonResponse({
          data: {
            intentId: 'connect_intent_login',
            url: 'https://connect.superrare.test/login?intentId=connect_intent_login',
            expiresAt: '2020-01-01T00:00:00.000Z',
          },
        });
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });

    await expect(resultPromise).resolves.toMatchObject({ status: 'authenticated' });
    expect(exchangeRequests).toHaveLength(1);
  });

  it('falls back to a bounded deadline when the intent expiry is unparseable', async () => {
    vi.useFakeTimers();
    try {
      const popup = createPopupStub();
      const emitter = createMessageEmitter();
      const client = createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: { open: () => popup, messageEvents: emitter.messageEvents },
        fetch: async () => jsonResponse({
          data: {
            intentId: 'connect_intent_login',
            url: 'https://connect.superrare.test/login?intentId=connect_intent_login',
            expiresAt: 'not-a-date',
          },
        }),
        sessionStorage: createMemoryStorage(),
      });

      const resultPromise = client.auth.login();
      await vi.waitFor(() => {
        expect(popup.replacedUrls).toHaveLength(1);
      });
      await vi.advanceTimersByTimeAsync(14 * 60_000);
      expect(popup.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(2 * 60_000);

      await expect(resultPromise).resolves.toEqual({ status: 'expired' });
      expect(popup.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the login when logout happens before the callback arrives', async () => {
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    await client.auth.logout();
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });

    await expect(resultPromise).resolves.toEqual({ status: 'cancelled' });
    expect(client.auth.getSession()).toBeUndefined();
  });

  it('keeps the login authenticated when logout happens during the profile lookup', async () => {
    // Once the session is committed the login has succeeded; a logout during
    // the best-effort profile lookup is a later event (login, then logout),
    // not a reason to report the login as failed.
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    let releaseProfile: (() => void) | undefined;
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/v1/connect/auth/exchange')) return sessionResponse();
        if (request.url.endsWith('/v1/connect/auth/logout')) return jsonResponse({ data: { revoked: true } });
        if (request.url.endsWith('/v1/connect/users/me')) {
          await new Promise<void>((resolve) => {
            releaseProfile = resolve;
          });
          return jsonResponse({
            data: {
              address: '0x0000000000000000000000000000000000000009',
              username: 'collector',
              fullName: null,
              avatarUri: null,
            },
          });
        }
        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(popup.replacedUrls).toHaveLength(1);
    });
    emitter.emit({ origin: 'https://connect.superrare.test', data: authCallbackMessage });
    await vi.waitFor(() => {
      expect(releaseProfile).toBeDefined();
    });

    // The session was committed before the profile lookup; logout now.
    await client.auth.logout();
    releaseProfile?.();

    await expect(resultPromise).resolves.toMatchObject({ status: 'authenticated' });
    // The login succeeded, but the later logout cleared the session.
    expect(client.auth.getSession()).toBeUndefined();
  });

  it('gives each client instance its own named browsing context', async () => {
    const openedTargets: string[] = [];
    const openedPopups: Array<ReturnType<typeof createPopupStub>> = [];
    const emitter = createMessageEmitter();
    const buildClient = (): ReturnType<typeof createSuperRareClient> =>
      createSuperRareClient({
        apiUrl: 'https://rare-api.test',
        createState: () => 'state_login',
        popup: {
          open: (_url, target) => {
            openedTargets.push(target);
            const openedPopup = createPopupStub();
            openedPopups.push(openedPopup);
            return openedPopup;
          },
          messageEvents: emitter.messageEvents,
        },
        fetch: async () => loginIntentCreationResponse(),
        sessionStorage: createMemoryStorage(),
      });

    // Serialization is per client, so two clients on one page can still have
    // a login each — they must not share a window name.
    const firstPromise = buildClient().auth.login();
    const secondPromise = buildClient().auth.login();
    await vi.waitFor(() => {
      expect(openedTargets).toHaveLength(2);
    });

    expect(new Set(openedTargets).size).toBe(2);

    // Settle both so neither watcher outlives the test.
    openedPopups.forEach((openedPopup) => {
      openedPopup.closed = true;
    });
    await expect(firstPromise).resolves.toEqual({ status: 'cancelled' });
    await expect(secondPromise).resolves.toEqual({ status: 'cancelled' });
  });

  it('refuses to navigate a popup to a non-web intent URL', async () => {
    const storage = createMemoryStorage();
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async () => jsonResponse({
        data: {
          intentId: 'connect_intent_login',
          url: 'javascript:alert(1)',
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
      }),
      sessionStorage: storage,
    });

    await expect(client.auth.login()).rejects.toThrow('Invalid Connect intent URL');
    expect(popup.replacedUrls).toEqual([]);
    expect(popup.closed).toBe(true);
  });

  it('cancels the login when logout lands while the intent is being created', async () => {
    // The generation check runs between the intent round trip and the watch:
    // a logout during creation must close the window, not proceed to a login
    // the user already walked away from.
    const emitter = createMessageEmitter();
    const popup = createPopupStub();
    let releaseIntent: (() => void) | undefined;
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async () => {
        await new Promise<void>((resolve) => {
          releaseIntent = resolve;
        });
        return loginIntentCreationResponse();
      },
      sessionStorage: createMemoryStorage(),
    });

    const resultPromise = client.auth.login();
    await vi.waitFor(() => {
      expect(releaseIntent).toBeDefined();
    });
    await client.auth.logout();
    releaseIntent?.();

    await expect(resultPromise).resolves.toEqual({ status: 'cancelled' });
    expect(popup.replacedUrls).toEqual([]);
    expect(popup.closed).toBe(true);
  });

  it('releases the popup when popup navigation throws', async () => {
    const storage = createMemoryStorage();
    const emitter = createMessageEmitter();
    const popup = createPopupStub();
    popup.location.replace = (): never => {
      throw new Error('navigation blocked');
    };
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async () => loginIntentCreationResponse(),
      sessionStorage: storage,
    });

    await expect(client.auth.login()).rejects.toThrow('navigation blocked');
    expect(popup.closed).toBe(true);
    expect(emitter.listenerCount()).toBe(0);
  });

  it('releases the popup when the intent URL is malformed', async () => {
    const storage = createMemoryStorage();
    const popup = createPopupStub();
    const emitter = createMessageEmitter();
    const client = createSuperRareClient({
      apiUrl: 'https://rare-api.test',
      createState: () => 'state_login',
      popup: { open: () => popup, messageEvents: emitter.messageEvents },
      fetch: async () => jsonResponse({
        data: {
          intentId: 'connect_intent_login',
          url: 'not a url',
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
      }),
      sessionStorage: storage,
    });

    await expect(client.auth.login()).rejects.toThrow('Invalid Connect intent URL');
    expect(popup.closed).toBe(true);
    expect(popup.replacedUrls).toEqual([]);
    expect(emitter.listenerCount()).toBe(0);
  });
});

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'Content-Type': 'application/json' },
  });
}

function connectIntentCreationResponse(intentId: string): Response {
  return jsonResponse({
    data: {
      intentId,
      url: `https://connect.superrare.test/intents/${intentId}`,
      expiresAt: '2026-06-22T00:00:00.000Z',
    },
  });
}

function isConnectActionRequest(
  value: unknown,
  type: 'checkout' | 'buy' | 'bid' | 'mint' | 'offer' | 'offer-accept' | 'offer-cancel',
): value is { action: { type: 'checkout' | 'buy' | 'bid' | 'mint' | 'offer' | 'offer-accept' | 'offer-cancel' } } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'action' in value &&
    typeof value.action === 'object' &&
    value.action !== null &&
    'type' in value.action &&
    value.action.type === type
  );
}

function createMemoryStorage(): ConnectSessionStorage {
  const values = new Map<string, string>();

  return {
    getItem(key): string | null {
      return values.get(key) ?? null;
    },
    setItem(key, value): void {
      values.set(key, value);
    },
    removeItem(key): void {
      values.delete(key);
    },
  };
}

describe('createSuperRareClient session storage resolution', () => {
  it('degrades to no persistence when reading localStorage throws (blocked storage)', () => {
    // A sandboxed or third-party iframe (Safari "block all cookies") makes the
    // globalThis.localStorage getter throw SecurityError. Default construction
    // must not propagate that — with eager init it would blank the whole app.
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('The operation is insecure.');
      },
    });

    try {
      expect(() => createSuperRareClient()).not.toThrow();
    } finally {
      if (descriptor === undefined) {
        Reflect.deleteProperty(globalThis, 'localStorage');
      } else {
        Object.defineProperty(globalThis, 'localStorage', descriptor);
      }
    }
  });
});
