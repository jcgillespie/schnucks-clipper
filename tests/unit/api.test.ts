import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert';
import { getCoupons, clipCoupon, withRetry, SessionData } from '../../src/api.js';

describe('API Client', () => {
  const sessionData: SessionData = {
    cookies: [],
    clientId: 'test-client-id',
    apiKey: 'test-api-key',
  };

  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('getCoupons should parse API response correctly', async () => {
    // Mock fetch for getCoupons
    global.fetch = mock.fn(async (input: RequestInfo | URL) => {
      if (input.toString().includes('/api/coupon-api/v1/coupons')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            codes: ['0'],
            messages: ['success'],
            data: [
              { id: 123, description: 'Test Coupon 1', clippedDate: null, expired: false },
              { id: 456, description: 'Test Coupon 2', clippedDate: '2024-01-01', expired: false }, // Already clipped
              { id: 789, description: 'Test Coupon 3', clippedDate: null, expired: true }, // Expired
            ],
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch to ${input}`);
    });

    const coupons = await getCoupons(sessionData);
    assert.strictEqual(coupons.length, 1);
    assert.strictEqual(coupons[0].id, '123');
  });

  test('getCoupons should match the successful HAR request headers and applicable cookies', async () => {
    const sessionWithCookies: SessionData = {
      clientId: 'test-client-id',
      apiKey: 'test-api-key',
      cookies: [
        {
          name: 'appSession',
          value: 'session-value',
          domain: '.schnucks.com',
          path: '/',
          expires: -1,
          secure: true,
        },
        {
          name: 'storeId',
          value: '123',
          domain: 'schnucks.com',
          path: '/api',
          expires: -1,
        },
        {
          name: 'otherSite',
          value: 'ignored',
          domain: '.example.com',
          path: '/',
          expires: -1,
        },
        {
          name: 'expired',
          value: 'ignored',
          domain: '.schnucks.com',
          path: '/',
          expires: 1,
        },
        {
          name: 'otherPath',
          value: 'ignored',
          domain: '.schnucks.com',
          path: '/digital-coupons',
          expires: -1,
        },
      ],
    };
    let capturedHeaders: Headers | undefined;

    global.fetch = mock.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = new Headers(init?.headers);
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      } as Response;
    });

    await getCoupons(sessionWithCookies);

    assert.strictEqual(
      capturedHeaders?.get('user-agent'),
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0',
    );
    assert.strictEqual(capturedHeaders?.get('accept'), '*/*');
    assert.strictEqual(
      capturedHeaders?.get('accept-language'),
      'en-US,en;q=0.9,es-MX;q=0.8,nl;q=0.7',
    );
    assert.strictEqual(
      capturedHeaders?.get('referer'),
      'https://schnucks.com/digital-coupons/all-coupons?',
    );
    assert.strictEqual(capturedHeaders?.get('x-schnucks-client-id'), 'test-client-id');
    assert.strictEqual(capturedHeaders?.get('cookie'), 'appSession=session-value; storeId=123');
    assert.strictEqual(capturedHeaders?.get('authorization'), 'test-api-key');
    assert.strictEqual(capturedHeaders?.get('x-schnucks-client-type'), 'WEB_EXT');
    assert.strictEqual(capturedHeaders?.get('sec-fetch-mode'), 'cors');
    assert.strictEqual(capturedHeaders?.get('content-type'), 'text/plain;charset=UTF-8');
  });

  test('getCoupons should throw auth failure on 401/403', async () => {
    const statuses = [401, 403];

    for (const status of statuses) {
      global.fetch = mock.fn(async (input: RequestInfo | URL) => {
        if (input.toString().includes('/api/coupon-api/v1/coupons')) {
          return {
            ok: false,
            status,
            json: async () => ({ data: null }),
          } as Response;
        }
        throw new Error(`Unexpected fetch to ${input}`);
      });

      await assert.rejects(() => getCoupons(sessionData), /AUTH_FAILED/);
    }
  });

  test('clipCoupon should return true on success', async () => {
    let requestInit: RequestInit | undefined;
    global.fetch = mock.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestInit = init;
      if (input.toString().includes('/api/coupon-api/v1/clipped')) {
        return {
          ok: true,
          status: 200,
          text: async () => 'OK',
        } as Response;
      }
      throw new Error(`Unexpected POST to ${input}`);
    });

    const success = await clipCoupon(sessionData, '123');
    assert.strictEqual(success, true);
    assert.strictEqual(requestInit?.method, 'POST');
    assert.deepStrictEqual(JSON.parse(String(requestInit?.body)), { couponId: 123 });
    const headers = new Headers(requestInit?.headers);
    assert.strictEqual(headers.get('authorization'), 'test-api-key');
    assert.strictEqual(headers.get('x-schnucks-client-type'), 'WEB_EXT');
    assert.strictEqual(headers.get('sec-fetch-mode'), 'cors');
    assert.strictEqual(headers.get('priority'), 'u=0');
  });

  test('clipCoupon should return false on non-OK response', async () => {
    global.fetch = mock.fn(async (input: RequestInfo | URL) => {
      if (input.toString().includes('/api/coupon-api/v1/clipped')) {
        return {
          ok: false,
          status: 500,
          headers: new Headers({ 'content-type': 'text/plain' }),
          text: async () => 'Internal Server Error',
        } as Response;
      }
      throw new Error(`Unexpected POST to ${input}`);
    });

    const success = await clipCoupon(sessionData, '123');
    assert.strictEqual(success, false);
  });

  test('clipCoupon should return false on fetch error', async () => {
    global.fetch = mock.fn(async (input: RequestInfo | URL) => {
      if (input.toString().includes('/api/coupon-api/v1/clipped')) {
        throw new Error('Network error');
      }
      throw new Error(`Unexpected POST to ${input}`);
    });

    const success = await clipCoupon(sessionData, '123');
    assert.strictEqual(success, false);
  });

  test('withRetry should retry and succeed', async () => {
    let attempts = 0;
    const result = await withRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error('Temporary failure');
        }
        return 'ok';
      },
      3,
      0,
    );

    assert.strictEqual(result, 'ok');
    assert.strictEqual(attempts, 3);
  });

  test('withRetry should throw after retries exhausted', async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        withRetry(
          async () => {
            attempts += 1;
            throw new Error('Always fails');
          },
          2,
          0,
        ),
      /Always fails/,
    );
    assert.strictEqual(attempts, 3);
  });
});
