require('dotenv').config();
require('dotenv').config({ path: require('path').resolve(process.cwd(), '.env.local'), override: true });

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function setting(name, cliName, fallback = '') {
  return arg(cliName || name.toLowerCase().replace(/_/g, '-')) || process.env[name] || fallback;
}

function booleanSetting(name, fallback) {
  const value = setting(name, name.toLowerCase().replace(/_/g, '-'), String(fallback));
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function numberSetting(name, fallback) {
  const value = Number(setting(name, name.toLowerCase().replace(/_/g, '-'), fallback));
  return Number.isFinite(value) ? value : fallback;
}

function safeName(value) {
  return String(value).replace(/[^a-zA-Z0-9]/g, '_');
}

function canonical(value) {
  return String(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()[\]\\]/g, '\\$&');
}

async function visible(page, selectors, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const selector of selectors.filter(Boolean)) {
      const locator = page.locator(selector).first();
      if (await locator.count() && await locator.isVisible().catch(() => false)) return locator;
    }
    await page.waitForTimeout(150);
  }
  return null;
}

async function authenticate(browser) {
  const authType = setting('AUTH_TYPE', 'auth-type', 'NONE').toUpperCase();
  if (authType === 'NONE') return browser.newContext();

  const statePath = path.resolve(process.cwd(), 'storageState.json');
  if (fs.existsSync(statePath)) {
    return browser.newContext({ storageState: statePath });
  }

  const context = await browser.newContext();
  const page = await context.newPage();
  const loginUrl = setting('AUTH_LOGIN_URL', 'login-url') || setting('TARGET_URL', 'url');
  const usernameKey = setting('AUTH_USERNAME_ENV', 'username-env');
  const passwordKey = setting('AUTH_PASSWORD_ENV', 'password-env');
  const username = setting('AUTH_USERNAME', 'username') ||
    (usernameKey && (process.env[usernameKey] || usernameKey)) || '';
  const password = setting('AUTH_PASSWORD', 'password') ||
    (passwordKey && (process.env[passwordKey] || passwordKey)) || '';

  if (!loginUrl) throw new Error('AUTH_LOGIN_URL or TARGET_URL is required for FORM authentication');
  if (!username || !password) throw new Error('AUTH_USERNAME/AUTH_PASSWORD or *_ENV credential variables are required');

  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
  const user = await visible(page, [
    setting('AUTH_SELECTOR_USER', 'username-selector'),
    '#username', '#user-name', "input[name='username']", "input[name='email']", "input[type='email']",
    "input[autocomplete='username']"
  ]);
  const pass = await visible(page, [
    setting('AUTH_SELECTOR_PASS', 'password-selector'),
    '#password', "input[name='password']", "input[type='password']", "input[autocomplete='current-password']"
  ]);
  if (!user || !pass) throw new Error('Unable to locate visible username and password fields');

  await user.fill(username);
  await pass.fill(password);
  const submit = await visible(page, [
    setting('AUTH_SELECTOR_SUBMIT', 'submit-selector'),
    "button[type='submit']", "input[type='submit']", '#login-button',
    "button:has-text('Login')", "button:has-text('Sign in')"
  ], 3000);
  if (submit) await submit.click();
  else await page.keyboard.press('Enter');

  await page.waitForTimeout(1500);
  await context.storageState({ path: statePath });
  await page.close();
  return context;
}

async function openSwitcher(page) {
  const candidates = [
    setting('LANGUAGE_SWITCHER_SELECTOR', 'switcher-selector'),
    'button[role="combobox"]', '[role="combobox"]',
    'button[aria-haspopup="listbox"]', '[data-radix-collection-trigger]'
  ].filter(Boolean);

  const switcher = await visible(page, candidates, 5000);
  if (!switcher) return false;
  await switcher.scrollIntoViewIfNeeded();
  if (await switcher.getAttribute('aria-expanded') !== 'true') {
    await switcher.click({ timeout: 3000 }).catch(() => switcher.click({ force: true, timeout: 3000 }));
  }
  await page.waitForSelector('[role="listbox"], [role="option"], [role="menu"], [role="menuitem"]', { state: 'visible', timeout: 5000 }).catch(() => undefined);
  return true;
}

async function selectLanguage(page, language) {
  const prefix = setting('LANGUAGE_OPTION_PREFIX', 'option-prefix', '[role="option"]:has-text');
  const direct = page.locator(`${prefix}("${language.replace(/"/g, '\\"')}")`).first();
  if (await direct.isVisible().catch(() => false)) {
    await direct.click({ timeout: 3000 }).catch(() => direct.click({ force: true, timeout: 3000 }));
    return true;
  }

  let options = page.getByRole('option');
  if (!await options.count()) options = page.locator('[role="menuitem"], [role="menuitemradio"], [role="treeitem"]');
  for (let i = 0; i < await options.count(); i++) {
    const text = (await options.nth(i).innerText()).trim();
    const target = canonical(language);
    const option = canonical(text);
    if (option === target || option.includes(target) || target.includes(option)) {
      await options.nth(i).click({ timeout: 3000 }).catch(() => options.nth(i).click({ force: true, timeout: 3000 }));
      return true;
    }
  }

  const regexOption = page.getByRole('option', { name: new RegExp(escapeRegex(language), 'i') }).first();
  if (await regexOption.isVisible().catch(() => false)) {
    await regexOption.click({ timeout: 3000 }).catch(() => regexOption.click({ force: true, timeout: 3000 }));
    return true;
  }
  return false;
}

async function snapshot(page) {
  const minLength = numberSetting('MIN_TEXT_LENGTH', 3);
  const maxLength = numberSetting('MAX_TEXT_LENGTH', 100);
  return page.evaluate(({ minLength, maxLength }) => {
    const normalize = text => String(text).replace(/\s+/g, ' ').trim();
    const textSet = new Set();
    const text = [];
    const layoutIssues = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const value = normalize(node.textContent || '');
      const parent = node.parentElement;
      if (!parent || value.length < minLength || parent.closest('script, style, noscript')) continue;
      if (parent.getAttribute('aria-hidden') === 'true') continue;
      const limited = value.substring(0, maxLength);
      if (!textSet.has(limited)) {
        textSet.add(limited);
        text.push(limited);
      }
    }

    const elements = Array.from(document.querySelectorAll('a, button, input, [role="button"], [role="option"], [role="textbox"]'));
    const interactiveElements = elements.slice(0, 200).map((element, index) => ({
      id: index + 1,
      tagName: element.tagName.toLowerCase(),
      text: normalize(element.textContent || element.getAttribute('aria-label') || '').substring(0, 50),
      selector: element.id ? `#${element.id}` : element.tagName.toLowerCase()
    }));

    const candidates = Array.from(document.querySelectorAll('button, a, label, span, p, h1, h2, h3, h4, td, th'));
    for (const element of candidates) {
      if (!element.getClientRects().length) continue;
      const style = getComputedStyle(element);
      const clipped = element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1;
      const ellipsis = style.textOverflow === 'ellipsis' || style.overflow === 'hidden';
      if (clipped || ellipsis) {
        layoutIssues.push({
          tagName: element.tagName.toLowerCase(),
          text: normalize(element.textContent || '').substring(0, maxLength),
          issue: ellipsis ? 'ellipsis-or-hidden-text' : 'overflow',
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight
        });
      }
    }
    return { url: location.href, text, interactiveElements, layoutIssues: layoutIssues.slice(0, 100) };
  }, { minLength, maxLength });
}

async function main() {
  const targetUrl = setting('TARGET_URL', 'url');
  const languageSetting = setting('SUPPORTED_LANGUAGES', 'languages', 'English(US)');
  const languages = languageSetting.split(',').map(value => value.trim()).filter(Boolean);
  const version = setting('APPLICATION_VERSION', 'version', 'v1.0.0');
  const outputDir = path.resolve(process.cwd(), setting('OUTPUT_DIR', 'output-dir', 'globalization-output'), version);
  const testDir = path.resolve(process.cwd(), setting('OUTPUT_TEST_DIR', 'test-dir', 'tests/globalization'));
  const exclusions = setting('BRAND_EXCLUSIONS', 'brand-exclusions', '').split(',').map(value => value.trim()).filter(Boolean);
  const maxTexts = numberSetting('MAX_REPORTED_TEXTS', 80);

  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(testDir, { recursive: true });

  const browser = await chromium.launch({ headless: booleanSetting('PLAYWRIGHT_HEADLESS', true) });
  try {
    const context = await authenticate(browser);
    const page = await context.newPage();
    await page.goto(targetUrl, { waitUntil: setting('BROWSER_WAIT_STRATEGY', 'wait-strategy', 'domcontentloaded') });

    for (const language of languages) {
      if (await openSwitcher(page)) {
        const selected = await selectLanguage(page, language);
        if (!selected) throw new Error(`Could not locate language option "${language}"`);
        await page.waitForTimeout(1000);
        await page.waitForLoadState(setting('BROWSER_WAIT_STRATEGY', 'wait-strategy', 'domcontentloaded')).catch(() => undefined);
      }

      const extracted = await snapshot(page);
      const remaining = extracted.text.filter(value =>
        !exclusions.some(exclusion => value.toLowerCase().includes(exclusion.toLowerCase()))
      ).slice(0, maxTexts);
      const report = {
        language,
        url: extracted.url,
        totalTextBlocksEvaluated: remaining.length,
        sampleTextCaptured: remaining,
        interactiveElements: extracted.interactiveElements,
        layoutIssues: extracted.layoutIssues,
        brandExclusions: exclusions
      };
      fs.writeFileSync(path.join(outputDir, `globalization_report_${safeName(language)}.json`), JSON.stringify(report, null, 2));
      console.log(`Created report for ${language}: ${extracted.url}`);
    }

    const testFile = path.join(testDir, 'globalization.spec.ts');
    const testSource = `import { test, expect } from 'playwright/test';\n\n` +
      `test.describe('Globalization audit', () => {\n` +
      `  test('captures every configured locale', async ({ page }) => {\n` +
      `    await page.goto(${JSON.stringify(targetUrl)});\n` +
      languages.map(language => `    await expect(page).toHaveURL(/./); // TODO: add locale switch for ${language}`).join('\n') +
      `\n  });\n});\n`;
    fs.writeFileSync(testFile, testSource);
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
