import { z } from 'zod';
import type { ConnectCurrentUser } from './api.js';
import type { ConnectAuthCallbackParams } from './callback-core.js';
import type { ConnectSession } from './session-storage-core.js';

/**
 * The hosted login page reports its auth callback to the opener with a
 * `postMessage`. The message carries one-time parameters (`intentId`,
 * `state`, `code`); the SDK verifies them against the pending auth it holds
 * in memory and exchanges the code server-side — the wallet and user info
 * are then read from the exchanged session, never from the message itself.
 */

export const CONNECT_AUTH_CALLBACK_MESSAGE_TYPE = 'superrare-connect:auth-callback';

const connectAuthCallbackMessageSchema = z.object({
  type: z.literal(CONNECT_AUTH_CALLBACK_MESSAGE_TYPE),
  intentId: z.string().min(1),
  state: z.string().min(1),
  code: z.string().min(1),
});

const browserAuthCallbackMessageSchema = connectAuthCallbackMessageSchema.extend({
  deliveryNonce: z.string().min(1).max(128),
});

const browserLoginFailedSchema = z.object({
  type: z.literal('superrare-connect:browser-login-failed'),
  intentId: z.string().min(1),
  reason: z.enum(['requester-unavailable', 'handshake-timeout', 'delivery-failed']),
});

export function parseConnectBrowserLoginFailure(data: unknown, intentId: string):
  z.infer<typeof browserLoginFailedSchema> | undefined {
  const parsed = browserLoginFailedSchema.safeParse(data);
  return parsed.success && parsed.data.intentId === intentId ? parsed.data : undefined;
}

const connectRequestOriginChallengeSchema = z.object({
  type: z.literal('superrare-connect:request-origin-challenge'),
  intentId: z.string().min(1),
  nonce: z.string().min(1).max(128),
});

/** Parses only challenges from the captured hosted window for this login. */
export function parseConnectRequestOriginChallenge(input: {
  data: unknown;
  origin: string;
  source: unknown;
  expectedOrigin: string;
  expectedSource: unknown;
  intentId: string;
}): { intentId: string; nonce: string } | undefined {
  if (
    input.origin !== input.expectedOrigin ||
    input.expectedSource === undefined ||
    input.expectedSource === null ||
    input.source !== input.expectedSource
  ) return undefined;

  const parsed = connectRequestOriginChallengeSchema.safeParse(input.data);
  if (!parsed.success || parsed.data.intentId !== input.intentId) return undefined;
  return { intentId: parsed.data.intentId, nonce: parsed.data.nonce };
}

/** Legacy window adapters need not implement postMessage; browser delivery does. */
export function hasConnectPostMessage(value: unknown): value is {
  postMessage: (message: unknown, targetOrigin: string) => void;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'postMessage' in value &&
    typeof value.postMessage === 'function'
  );
}

export type ConnectAuthCallbackMessageParseResult =
  | { ok: true; params: ConnectAuthCallbackParams; deliveryNonce?: string }
  | { ok: false; error: 'origin_mismatch' | 'not_auth_callback' | 'malformed_message' };

/**
 * Validates a `message` event candidate for the popup login flow. Unrelated
 * messages (other extensions, other SDKs) resolve to `not_auth_callback` so
 * callers can ignore them silently; a message that claims to be an auth
 * callback but fails validation is reported distinctly.
 */
export function parseConnectAuthCallbackMessage(input: {
  data: unknown;
  origin: string;
  expectedOrigin: string;
  browserDelivery?: boolean;
}): ConnectAuthCallbackMessageParseResult {
  if (!isAuthCallbackShaped(input.data)) {
    return { ok: false, error: 'not_auth_callback' };
  }

  if (input.origin !== input.expectedOrigin) {
    return { ok: false, error: 'origin_mismatch' };
  }

  const result = input.browserDelivery
    ? browserAuthCallbackMessageSchema.safeParse(input.data)
    : connectAuthCallbackMessageSchema.safeParse(input.data);
  if (!result.success) {
    return { ok: false, error: 'malformed_message' };
  }

  return {
    ok: true,
    params: {
      intentId: result.data.intentId,
      state: result.data.state,
      code: result.data.code,
    },
    ...('deliveryNonce' in result.data && typeof result.data.deliveryNonce === 'string'
      ? { deliveryNonce: result.data.deliveryNonce } : {}),
  };
}

function isAuthCallbackShaped(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    'type' in data &&
    data.type === CONNECT_AUTH_CALLBACK_MESSAGE_TYPE
  );
}

export type ConnectPopupLoginResult =
  | {
    /** The popup completed the login; the session is stored and active. */
    status: 'authenticated';
    session: ConnectSession;
    /** Profile of the signed-in user; `undefined` when the lookup fails. */
    user: ConnectCurrentUser | undefined;
  }
  | {
    /**
     * The user closed the popup before completing the login, or (redirect
     * display) a logout landed before the page navigated to the hosted login.
     */
    status: 'cancelled';
  }
  | {
    /** The login intent expired while the popup was open. */
    status: 'expired';
  }
  | {
    /**
     * `display: 'redirect'` only: the page is navigating to the hosted login.
     * The session arrives on the return page through `auth.handleRedirectCallback`.
     */
    status: 'redirected';
  };

export type ConnectHostedUrlResult =
  | { ok: true; origin: string }
  | { ok: false; error: 'unparseable' | 'unsupported_protocol' };

const loopbackHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Validates a hosted URL before the SDK navigates a window to it. The URL
 * comes from Rare API, but this is the last boundary before an actual
 * navigation: a `javascript:` or `data:` URL would execute in the opened
 * window, and a plaintext `http:` page could be swapped by an on-path
 * attacker — and its origin would then be the one the SDK trusts for the
 * auth callback. Plain `http:` is therefore allowed only for loopback hosts
 * (local development), mirroring Rare API's own origin policy.
 */
export function resolveConnectHostedUrl(url: string): ConnectHostedUrlResult {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { ok: false, error: 'unparseable' };
  }

  if (parsedUrl.protocol === 'https:') {
    return { ok: true, origin: parsedUrl.origin };
  }

  if (parsedUrl.protocol === 'http:' && loopbackHostnames.has(parsedUrl.hostname)) {
    return { ok: true, origin: parsedUrl.origin };
  }

  return { ok: false, error: 'unsupported_protocol' };
}
