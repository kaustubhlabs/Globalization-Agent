---
name: globalization-agent
description: Audit a web application across configured locales. Use for authentication, locale crawling, visible-text extraction, untranslated/mixed-language detection, clipping and wrapping checks, JSON reporting, and Playwright test generation.
---

# Globalization Agent

Perform a complete globalization and internationalization QA pass without reading raw HTML.
Work from extracted element snapshots and reports only.

## Inputs

Accept configuration from environment variables or CLI arguments:

- `TARGET_URL` / `--url`
- `SUPPORTED_LANGUAGES` / `--languages` (comma separated)
- `DEFAULT_LANGUAGE` / `--default-language`
- `AUTH_TYPE` / `--auth-type`: `NONE` or `FORM`
- `AUTH_LOGIN_URL` / `--login-url`
- `AUTH_USERNAME_ENV` / `AUTH_USERNAME` / `--username`
- `AUTH_PASSWORD_ENV` / `AUTH_PASSWORD` / `--password`
- `LANGUAGE_SWITCHER_SELECTOR`
- `LANGUAGE_OPTION_PREFIX`
- `BRAND_EXCLUSIONS`
- `PLAYWRIGHT_HEADLESS`
- `OUTPUT_DIR`
- `OUTPUT_TEST_DIR`
- `MIN_TEXT_LENGTH`
- `MAX_TEXT_LENGTH`
- `MAX_REPORTED_TEXTS`

Never persist or print plaintext credentials.

## Workflow

1. Load environment configuration from `.env` or `.env.local`.
2. Launch Playwright Chromium.
3. Authenticate:
   - `NONE`: create a clean browser context.
   - `FORM`: reuse `storageState.json` when present; otherwise discover the login URL, username, password, and submit controls, submit credentials, verify authentication, and cache the browser state.
4. Navigate to the target route.
5. For each supported language:
   - open the configured language switcher;
   - select the exact configured language label;
   - wait for the route to settle;
   - extract only visible text and a compact actionable-element map;
   - collect basic layout measurements for overflow, clipping, and text wrapping;
   - remove brand exclusions;
   - write one JSON report.
6. Generate a Playwright TypeScript audit spec when test output is requested.
7. Analyze the reports and return findings grouped by severity and locale.

## Extraction Rules

Do not inspect raw HTML. Use DOM text nodes and Playwright locators only.
The browser-side snapshot must include:

- page URL
- deduplicated visible text
- actionable interactive elements
- overflow/clipping indicators
- text-wrap indicators

Exclude `SCRIPT`, `STYLE`, `NOSCRIPT`, `aria-hidden`, whitespace-only nodes, and text shorter than `MIN_TEXT_LENGTH`.

## Validation Rules

### Translation

- Detect visible English text that remains in a non-English locale.
- Flag brand terms and technical strings only when absent from `BRAND_EXCLUSIONS`.
- Detect mixed-language sentences, especially English fragments inside localized text.
- Distinguish code, commands, URLs, email addresses, currencies, and genuine proper nouns before reporting them.

### Layout

- Detect horizontal/vertical clipping and `text-overflow: ellipsis`.
- Detect containers where `scrollWidth > clientWidth` or `scrollHeight > clientHeight`.
- Detect suspicious broken wrapping where a word or component label is unexpectedly split.
- Verify dates, numerals, currency markers, and reading direction follow the active locale.

### Route Scope

Preserve route intent and crawl map. Test only routes and actions supported by the target application.
Do not perform destructive actions, purchases, account deletion, or privileged mutations.

## Report Findings

Write the report under `OUTPUT_DIR/<version>/` or `globalization-output/<version>/`.
Use this shape:

```json
{
  "language": "English(US)",
  "url": "https://example.com/",
  "totalTextBlocksEvaluated": 21,
  "sampleTextCaptured": ["Example"],
  "interactiveElements": [],
  "layoutIssues": [],
  "brandExclusions": []
}
```

For findings, include locale, route, evidence, severity, category, and remediation guidance.
Do not claim a defect when the evidence is ambiguous; mark it as an observation.

## Run

From the repository containing this skill:

```bash
node skills/globalization-agent/scripts/run-audit.js
```

Optional:

```bash
node skills/globalization-agent/scripts/run-audit.js --url https://example.com --languages "English(US),Deutsch(Germany)" --auth-type NONE
```
