import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs/promises';
import path from 'path';
import { loadSessionData, saveSessionData, isSessionValid } from '../../src/session.js';
import { config } from '../../src/config.js';

describe('Session Management', () => {
  const testSessionPath = path.join(config.dataPath, 'test-session.json');

  before(async () => {
    await fs.mkdir(config.dataPath, { recursive: true });
  });

  after(async () => {
    try {
      await fs.unlink(testSessionPath);
    } catch {
      // Ignore error if file doesn't exist
    }
  });

  test('loadSessionData should return empty structure if session file is missing', async () => {
    // Override config session file for test
    const originalSessionFile = config.sessionFile;
    (config as { sessionFile: string }).sessionFile = path.join(
      config.dataPath,
      'non-existent.json',
    );

    try {
      const sessionData = await loadSessionData();
      assert.deepStrictEqual(sessionData, { cookies: [], clientId: '' });
    } finally {
      (config as { sessionFile: string }).sessionFile = originalSessionFile;
    }
  });

  test('saveSessionData should persist storage state to disk', async () => {
    const sessionData = {
      cookies: [
        {
          name: 'test-cookie',
          value: 'test-value',
          domain: 'example.com',
          path: '/',
          expires: Date.now() / 1000 + 3600,
        },
      ],
      clientId: 'test-client-id',
    };

    // Override config session file for test
    const originalSessionFile = config.sessionFile;
    (config as { sessionFile: string }).sessionFile = testSessionPath;

    try {
      await saveSessionData(sessionData);
      await fs.access(testSessionPath);
      const content = JSON.parse(await fs.readFile(testSessionPath, 'utf8')) as {
        cookies: { name: string }[];
      };
      assert.ok(content.cookies.some((c) => c.name === 'test-cookie'));
    } finally {
      (config as { sessionFile: string }).sessionFile = originalSessionFile;
    }
  });

  test('loadSessionData should return empty structure on invalid JSON', async () => {
    const originalSessionFile = config.sessionFile;
    const invalidSessionPath = path.join(config.dataPath, 'invalid-session.json');
    (config as { sessionFile: string }).sessionFile = invalidSessionPath;

    try {
      await fs.writeFile(invalidSessionPath, '{not-json', 'utf8');
      const sessionData = await loadSessionData();
      assert.deepStrictEqual(sessionData, { cookies: [], clientId: '' });
    } finally {
      (config as { sessionFile: string }).sessionFile = originalSessionFile;
      try {
        await fs.unlink(invalidSessionPath);
      } catch {
        // Ignore error if file doesn't exist
      }
    }
  });

  test('isSessionValid should fail when clientId is missing', async () => {
    const isValid = await isSessionValid({ cookies: [], clientId: '' });
    assert.strictEqual(isValid, false);
  });

  test('isSessionValid should fail when cookies are missing', async () => {
    const isValid = await isSessionValid({ cookies: [], clientId: 'id', apiKey: 'key' });
    assert.strictEqual(isValid, false);
  });

  test('isSessionValid should fail when API key is missing', async () => {
    const isValid = await isSessionValid({
      clientId: 'id',
      cookies: [{ name: 'session', value: '1', domain: 'example.com', path: '/', expires: 0 }],
    });
    assert.strictEqual(isValid, false);
  });

  test('isSessionValid should fail when no auth cookies found', async () => {
    const isValid = await isSessionValid({
      clientId: 'id',
      apiKey: 'key',
      cookies: [
        { name: 'other', value: '1', domain: 'example.com', path: '/', expires: 9999999999 },
      ],
    });
    assert.strictEqual(isValid, false);
  });

  test('isSessionValid should fail when auth cookies expired', async () => {
    const isValid = await isSessionValid({
      clientId: 'id',
      apiKey: 'key',
      cookies: [{ name: 'session', value: '1', domain: 'example.com', path: '/', expires: 1 }],
    });
    assert.strictEqual(isValid, false);
  });

  test('isSessionValid should pass when auth cookie valid', async () => {
    const isValid = await isSessionValid({
      clientId: 'id',
      apiKey: 'key',
      cookies: [
        { name: 'session', value: '1', domain: 'example.com', path: '/', expires: 9999999999 },
      ],
    });
    assert.strictEqual(isValid, true);
  });

  test('isSessionValid should pass for non-expiring auth cookie', async () => {
    const isValid = await isSessionValid({
      clientId: 'id',
      apiKey: 'key',
      cookies: [{ name: 'token', value: '1', domain: 'example.com', path: '/', expires: 0 }],
    });
    assert.strictEqual(isValid, true);
  });

  test('saveSessionData should set secure file permissions (0600)', async () => {
    const sessionData = {
      cookies: [],
      clientId: 'test-id',
    };
    const originalSessionFile = config.sessionFile;
    (config as { sessionFile: string }).sessionFile = testSessionPath;

    try {
      await saveSessionData(sessionData);
      const stats = await fs.stat(testSessionPath);
      // Mode contains file type as well, so we mask with 0777
      const mode = stats.mode & 0o777;
      assert.strictEqual(mode, 0o600, `Expected mode 0600, got ${mode.toString(8)}`);
    } finally {
      (config as { sessionFile: string }).sessionFile = originalSessionFile;
    }
  });

  test('loadSessionData should load from SESSION_JSON_B64 env var', async () => {
    const sessionData = {
      cookies: [
        {
          name: 'session',
          value: 'cookie-val',
          domain: 'schnucks.com',
          path: '/',
          expires: 9999999999,
        },
      ],
      clientId: 'injected-client-id',
    };
    const encoded = Buffer.from(JSON.stringify(sessionData)).toString('base64');
    const originalB64 = config.sessionJsonB64;
    (config as { sessionJsonB64?: string }).sessionJsonB64 = encoded;

    try {
      const loaded = await loadSessionData();
      assert.strictEqual(loaded.clientId, 'injected-client-id');
      assert.strictEqual(loaded.cookies.length, 1);
      assert.strictEqual(loaded.cookies[0].name, 'session');
    } finally {
      (config as { sessionJsonB64?: string }).sessionJsonB64 = originalB64;
    }
  });

  test('loadSessionData SESSION_JSON_B64 takes precedence over file', async () => {
    // Write a different session to the file
    const fileSession = { cookies: [], clientId: 'file-client-id' };
    const originalSessionFile = config.sessionFile;
    (config as { sessionFile: string }).sessionFile = testSessionPath;
    await saveSessionData(fileSession);

    // Set config b64 with different data
    const envSession = { cookies: [], clientId: 'env-client-id' };
    const encoded = Buffer.from(JSON.stringify(envSession)).toString('base64');
    const originalB64 = config.sessionJsonB64;
    (config as { sessionJsonB64?: string }).sessionJsonB64 = encoded;

    try {
      const loaded = await loadSessionData();
      assert.strictEqual(
        loaded.clientId,
        'env-client-id',
        'SESSION_JSON_B64 should take precedence over file',
      );
    } finally {
      (config as { sessionFile: string }).sessionFile = originalSessionFile;
      (config as { sessionJsonB64?: string }).sessionJsonB64 = originalB64;
    }
  });
});
