import { config } from './config.js';
import { logger } from './logger.js';

export interface Coupon {
  id: string; // Internalized as string for consistency
  description: string;
  isClipped: boolean;
  source?: string;
}

interface RawCoupon {
  id: number | string;
  description: string | null;
  clippedDate: string | null;
  expired: boolean;
}

export interface SessionData {
  cookies: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    secure?: boolean;
  }>;
  clientId: string;
  apiKey?: string;
}

/**
 * Extracts the schnucks-client-id directly from session data
 */
function getClientId(sessionData: SessionData): string {
  if (!sessionData.clientId) {
    throw new Error(
      'MISSING_CLIENT_ID: schnucks-client-id not found in session data. Please re-authenticate.',
    );
  }

  logger.debug('Using stored schnucks-client-id', { clientId: sessionData.clientId });
  return sessionData.clientId;
}

function getApiKey(sessionData: SessionData): string {
  if (!sessionData.apiKey) {
    throw new Error(
      'MISSING_API_KEY: Schnucks API configuration not found. Please reinitialize the session.',
    );
  }

  return sessionData.apiKey;
}

function getCookiesHeader(sessionData: SessionData, url: URL): string {
  const hostname = url.hostname.toLowerCase();
  const requestPath = url.pathname;
  const nowSeconds = Date.now() / 1000;

  return sessionData.cookies
    .filter((cookie) => {
      const domain = cookie.domain.replace(/^\./, '').toLowerCase();
      const domainMatches = hostname === domain || hostname.endsWith(`.${domain}`);
      const cookiePath = cookie.path || '/';
      const pathMatches =
        requestPath === cookiePath ||
        (requestPath.startsWith(cookiePath) &&
          (cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/'));
      const isExpired = cookie.expires > 0 && cookie.expires <= nowSeconds;
      const requiresHttps = cookie.secure === true && url.protocol !== 'https:';

      return domainMatches && pathMatches && !isExpired && !requiresHttps;
    })
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join('; ');
}

const getHeaders = (clientId: string, sessionData: SessionData, url: URL) => ({
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0',
  Authorization: getApiKey(sessionData),
  'X-SCHNUCKS-CLIENT-ID': clientId,
  'X-SCHNUCKS-CLIENT-TYPE': 'WEB_EXT',
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9,es-MX;q=0.8,nl;q=0.7',
  Referer: `${config.schnucksBaseUrl}/digital-coupons/all-coupons?`,
  Cookie: getCookiesHeader(sessionData, url),
  DNT: '1',
  'Sec-GPC': '1',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin',
});

export async function getCoupons(sessionData: SessionData): Promise<Coupon[]> {
  const url = `${config.schnucksBaseUrl}/api/coupon-api/v1/coupons`;
  const clientId = getClientId(sessionData);

  logger.debug('Fetching coupons from API', { url, clientId });

  const response = await fetch(url, {
    headers: {
      ...getHeaders(clientId, sessionData, new URL(url)),
      'Content-Type': 'text/plain;charset=UTF-8',
    },
  });

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error('AUTH_FAILED: Session has expired or is invalid.');
    }
    throw new Error(`API_ERROR: Failed to fetch coupons.Status: ${response.status} `);
  }

  const { data } = (await response.json()) as { data: RawCoupon[] | null };
  return (data || [])
    .filter((c: RawCoupon) => c.clippedDate === null && c.expired === false)
    .map((c: RawCoupon) => ({
      id: String(c.id),
      description: c.description || 'No description',
      isClipped: false,
    }));
}

export async function clipCoupon(sessionData: SessionData, couponId: string): Promise<boolean> {
  const url = `${config.schnucksBaseUrl}/api/coupon-api/v1/clipped`;
  const clientId = getClientId(sessionData);

  try {
    logger.debug('Clipping coupon via fetch', { couponId, url, clientId });

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        ...getHeaders(clientId, sessionData, new URL(url)),
        'Content-Type': 'text/plain;charset=UTF-8',
        Origin: config.schnucksBaseUrl,
        Priority: 'u=0',
      },
      body: JSON.stringify({ couponId: Number(couponId) }),
    });

    if (!response.ok) {
      const text = await response.text();
      logger.warn('Failed to clip coupon', {
        couponId,
        status: response.status,
        contentType: response.headers.get('content-type'),
        responseBodyLength: text.length,
      });
      return false;
    }

    return true;
  } catch (error) {
    logger.error('Error clipping coupon', {
      couponId,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return false;
  }
}

export async function withRetry<T>(fn: () => Promise<T>, retries = 3, delay = 1000): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (retries <= 0) throw error;
    logger.warn('Operation failed, retrying...', { retriesLeft: retries - 1, delay });
    await new Promise((resolve) => setTimeout(resolve, delay));
    return withRetry(fn, retries - 1, delay * 2);
  }
}
