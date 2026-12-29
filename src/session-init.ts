import playwright from 'playwright-chromium';
const { chromium } = playwright;
import { execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { saveSessionData } from './session.js';
import { SessionData } from './api.js';
import { config } from './config.js';

async function initializeSession() {
  console.log('Launching Chrome. Sign in (and complete TFA) in that window.');

  // Own Chrome (not Playwright's), since Playwright-launched browsers get blocked.
  // shortcut: macOS default path, set CHROME_PATH elsewhere.
  const chrome = spawn(
    process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--remote-debugging-port=9222', `--user-data-dir=${join(homedir(), '.schnucks-chrome')}`],
    { stdio: 'ignore' },
  );
  const cdpUrl = 'http://localhost:9222';
  for (let i = 0; ; i++) {
    try {
      await fetch(`${cdpUrl}/json/version`);
      break;
    } catch (e) {
      if (i >= 30) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const browser = await chromium.connectOverCDP(cdpUrl);
  const context = browser.contexts()[0];
  const page = await context.newPage();

  await page.goto(config.schnucksBaseUrl);

  console.log('>>> PRESS ENTER IN THIS TERMINAL ONCE YOU HAVE COMPLETED LOGIN AND TFA <<<');

  // Wait for user to press enter in the terminal
  await new Promise((resolve) => {
    process.stdin.once('data', (data) => {
      process.stdin.pause();
      resolve(data);
    });
  });

  try {
    const storageState = await context.storageState();

    // Extract client ID from localStorage
    const origin = storageState.origins.find(
      (o) => o.origin === config.schnucksBaseUrl || o.origin.includes('schnucks.com'),
    );
    const clientIdObj = origin?.localStorage.find((item) => item.name === 'schnucks-client-id');

    if (!clientIdObj) {
      throw new Error('Could not find schnucks-client-id in storage state');
    }

    const apiKey = await page.evaluate(
      () =>
        (
          window as Window & {
            __ENV?: { NEXT_PUBLIC_SCHNUCKS_API_KEY?: string };
          }
        ).__ENV?.NEXT_PUBLIC_SCHNUCKS_API_KEY,
    );
    if (!apiKey) {
      throw new Error('Could not find NEXT_PUBLIC_SCHNUCKS_API_KEY in Schnucks runtime config');
    }

    const couponUrl = new URL('/api/coupon-api/v1/coupons', config.schnucksBaseUrl).toString();
    const couponCookies = await context.cookies(couponUrl);
    if (couponCookies.length === 0) {
      throw new Error('No cookies apply to the coupon API. Please complete sign-in and try again.');
    }

    // Explicitly map Playwright storage state to SessionData to ensure compatibility
    const sessionData: SessionData = {
      clientId: clientIdObj.value,
      apiKey,
      cookies: couponCookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        expires: c.expires,
        secure: c.secure,
      })),
    };

    await saveSessionData(sessionData);
    // Uses gh's default repo for the current directory.
    execFileSync('gh', ['secret', 'set', 'SESSION_JSON_B64'], {
      input: Buffer.from(JSON.stringify(sessionData, null, 2)).toString('base64'),
    });
    console.log('✅ Session saved to data/session.json and uploaded to SESSION_JSON_B64.');
  } catch (error) {
    console.error(
      `❌ Session init failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  } finally {
    await browser.close(); // over CDP this only disconnects
    chrome.kill();
  }
}

initializeSession()
  .then(() => {
    process.exit(process.exitCode ?? 0);
  })
  .catch((err) => {
    console.error('❌ Fatal error during session initialization:', err);
    process.exit(1);
  });
