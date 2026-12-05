import { chromium } from "playwright";

const origin = "https://app.ecocoach.net";
const apiHost = "api.ecocoach.net";
const username = process.env.USERNAME;
const password = process.env.PASSWORD;

const primaryReadOnlyPaths = [
  "/",
  "/trading/gold",
  "/trading/silver",
  "/trading/copper",
  "/trading/brent_oil",
  "/trading/platinum",
  "/trading/coin_emami",
  "/trading/tether",
  "/trading/bitcoin",
  "/trading/ethereum",
  "/wallet",
  "/portfolio",
  "/profile",
  "/account",
  "/orders",
  "/history"
];

const blockedSegments = new Set([
  "login", "register", "logout", "signout", "forgot-password", "reset-password",
  "deposit", "withdraw", "withdrawal", "transfer", "payment", "checkout",
  "confirm", "execute", "submit", "delete", "remove", "cancel",
  "buy", "sell", "purchase", "create", "new", "settle", "verify"
]);

const featurePatterns = [
  ["wallet", /کیف\s*پول|wallet/i],
  ["balance", /موجودی|balance/i],
  ["orders", /سفارش|order/i],
  ["history", /تاریخچه|history|transaction/i],
  ["assets", /دارایی|asset|portfolio/i],
  ["markets", /بازار|market/i],
  ["profile", /پروفایل|profile|حساب کاربری|account/i],
  ["buy-control", /خرید|buy/i],
  ["sell-control", /فروش|sell/i],
  ["price", /قیمت|price/i],
  ["fees", /کارمزد|fee/i],
  ["deposit-control", /واریز|deposit/i],
  ["withdrawal-control", /برداشت|withdraw/i],
  ["transfer-control", /انتقال|transfer/i],
  ["swap-conversion", /سوآپ|تبدیل|convert|conversion|swap/i],
  ["limit-order", /سفارش محدود|limit order/i],
  ["market-order", /سفارش بازار|market order/i],
  ["order-book", /دفتر سفارش|order book|bid|ask/i],
  ["stop-loss", /حد ضرر|stop loss/i],
  ["minimum-order", /حداقل سفارش|minimum order|min order/i],
  ["spread-or-slippage", /اختلاف قیمت|لغزش|spread|slippage/i],
  ["chart", /نمودار|chart|tradingview/i],
  ["automated-trading", /ربات|خودکار|automated|automatic trading/i],
  ["api-or-websocket", /websocket|\bapi\b|socket connection/i]
];

const fieldPatterns = [
  ["amount-field", /مبلغ|مقدار|تعداد|amount|quantity/i],
  ["price-field", /قیمت|price/i],
  ["asset-field", /دارایی|نماد|asset|symbol/i],
  ["date-field", /تاریخ|date/i],
  ["search-field", /جستجو|search/i],
  ["verification-field", /کد تایید|verification|otp/i],
  ["password-field", /رمز|password/i]
];

function featureTags(values) {
  const combined = values.join(" ");
  return featurePatterns.filter(([, pattern]) => pattern.test(combined)).map(([tag]) => tag);
}

function safePath(pathname) {
  if (!pathname || !pathname.startsWith("/") || pathname.startsWith("//")) return false;
  const segments = pathname.split("/").filter(Boolean).map(s => s.toLowerCase());
  if (!segments.length) return true;
  if (!["trading", "wallet", "portfolio", "profile", "account", "orders", "history"].includes(segments[0])) return false;
  if (segments.length > 3 || segments.some(s => blockedSegments.has(s))) return false;
  return segments.every(s => /^[a-z_-]+$/i.test(s));
}

function sanitizedApiPath(pathname) {
  return pathname
    .replace(/\/[0-9]+(?=\/|$)/g, "/[id]")
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{20,}(?=\/|$)/gi, "/[id]")
    .slice(0, 150);
}

function summarizeJsonShape(value) {
  if (Array.isArray(value)) {
    return {
      type: "array",
      count: value.length,
      itemKeys: value.length && value[0] && typeof value[0] === "object"
        ? Object.keys(value[0]).slice(0, 40)
        : []
    };
  }
  if (!value || typeof value !== "object") return { type: typeof value };

  const arrays = [];
  for (const [key, item] of Object.entries(value)) {
    if (Array.isArray(item)) {
      arrays.push({
        key: key.slice(0, 60),
        count: item.length,
        itemKeys: item.length && item[0] && typeof item[0] === "object"
          ? Object.keys(item[0]).slice(0, 40)
          : []
      });
    }
  }
  return {
    type: "object",
    keys: Object.keys(value).slice(0, 60),
    arrays: arrays.slice(0, 25)
  };
}

async function visibleTextValues(page, selector) {
  return page.locator(selector).evaluateAll(elements => elements
    .filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })
    .map(element => (element.innerText || element.getAttribute("aria-label") || "").trim())
    .filter(Boolean));
}

async function collectSafeLinks(page) {
  const hrefs = await page.locator("a[href]").evaluateAll(elements =>
    elements.map(element => element.href).filter(Boolean)
  );
  const paths = new Set();
  for (const href of hrefs) {
    try {
      const url = new URL(href, origin);
      if (url.origin === origin && safePath(url.pathname)) paths.add(url.pathname);
    } catch {}
  }
  return [...paths];
}

async function inspectPage(page, path) {
  const headings = await visibleTextValues(page, "h1,h2,h3,[role=heading]");
  const controls = await visibleTextValues(page, "button,[role=button],[role=tab],[role=menuitem]");
  const labels = await visibleTextValues(page, "label,th");
  const fields = await page.locator("input,textarea,select").evaluateAll(elements =>
    elements.filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }).map(element => ({
      type: element.getAttribute("type") || element.tagName.toLowerCase(),
      label: [
        element.getAttribute("placeholder") || "",
        element.getAttribute("aria-label") || "",
        element.getAttribute("name") || ""
      ].join(" "),
      disabled: Boolean(element.disabled)
    }))
  );

  return {
    path,
    features: featureTags([...headings, ...controls, ...labels]),
    visibleFieldTypes: [...new Set(fields.map(field => field.type))].slice(0, 10),
    fieldPurposes: [...new Set(fields.flatMap(field =>
      fieldPatterns.filter(([, pattern]) => pattern.test(field.label)).map(([tag]) => tag)
    ))],
    visibleFieldCount: Math.min(fields.length, 30),
    visibleDisabledFields: fields.filter(field => field.disabled).length,
    tableCount: await page.locator("table,[role=table]").count(),
    selectCount: await page.locator("select,[role=combobox]").count(),
    formCount: await page.locator("form").count(),
    links: await collectSafeLinks(page),
    bodyTextLength: await page.locator("body").innerText().then(value => value.length).catch(() => 0)
  };
}

if (!username || !password) {
  console.log("AUDIT_STATUS=missing_required_repository_secrets");
  process.exit(1);
}

let browser;
let context;

try {
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    locale: "fa-IR",
    timezoneId: "Asia/Tehran",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36"
  });

  let loginSubmissionAllowed = true;
  let nonReadOnlyRequestsBlocked = 0;
  const apiEvents = [];
  const pageReports = [];

  // Strict guard from the first request:
  // only the exact EcoCoach password-login POST is permitted; all later non-GET
  // traffic is blocked, regardless of URL or body.
  await context.route("**/*", async route => {
    const request = route.request();
    const method = request.method().toUpperCase();
    const url = new URL(request.url());

    if (["GET", "HEAD", "OPTIONS"].includes(method)) {
      await route.continue();
      return;
    }

    const isExactLoginPost =
      loginSubmissionAllowed &&
      method === "POST" &&
      url.hostname === apiHost &&
      url.pathname === "/api/auth/login-password/";

    if (isExactLoginPost) {
      await route.continue();
      return;
    }

    nonReadOnlyRequestsBlocked += 1;
    await route.abort();
  });

  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("console", () => {});
  page.on("pageerror", () => {});
  page.on("requestfailed", () => {});

  // Response telemetry records endpoint names and JSON schema only.
  // Response values, IDs, money amounts, balances, tokens, and raw bodies never leave memory.
  page.on("response", async response => {
    try {
      const url = new URL(response.url());
      if (url.hostname !== apiHost || !url.pathname.startsWith("/api/")) return;
      if (apiEvents.length >= 120) return;

      const event = {
        path: sanitizedApiPath(url.pathname),
        method: response.request().method().toUpperCase(),
        status: response.status(),
        contentType: (response.headers()["content-type"] || "").split(";")[0].slice(0, 40)
      };

      if (event.contentType.includes("json")) {
        const length = Number(response.headers()["content-length"] || 0);
        if (!length || length <= 1500000) {
          try {
            const json = await response.json();
            event.shape = summarizeJsonShape(json);
          } catch {
            event.shape = { type: "unavailable" };
          }
        } else {
          event.shape = { type: "omitted", reason: "response_too_large" };
        }
      }
      apiEvents.push(event);
    } catch {
      // Ignore telemetry failures; never log raw exceptions or response contents.
    }
  });

  const initialResponse = await page.goto(origin + "/login", {
    waitUntil: "domcontentloaded",
    timeout: 45000
  });
  await page.waitForTimeout(8000);
  const passwordField = page.locator('input[type="password"]:visible').first();
  await passwordField.waitFor({ state: "visible", timeout: 12000 }).catch(() => {});
  const usernameField = page.locator('input:visible:not([type="password"])').first();

  if (!(await passwordField.count()) || !(await usernameField.count())) {
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const title = await page.title().catch(() => "");
    console.log("AUDIT_STATUS=login_form_unavailable");
    console.log(JSON.stringify({
      path: new URL(page.url()).pathname,
      responseStatus: initialResponse?.status() ?? null,
      pageClass: /cloudflare|challenge|security|verify|captcha/i.test(title) ? "security_challenge" :
        /error|blocked|denied/i.test(title) ? "blocked_or_error" : "other_page",
      bodySignals: {
        hasEcoCoachText: /Eco.?Coach|اکوکوچ/i.test(bodyText),
        hasChallengeText: /challenge|captcha|verify|security check/i.test(bodyText),
        hasAccessDeniedText: /access denied|forbidden|blocked|دسترسی غیرمجاز/i.test(bodyText),
        hasLoginText: /ورود|login/i.test(bodyText)
      },
      inputCount: await page.locator("input").count(),
      apiEvents
    }, null, 2));
    process.exitCode = 1;
  } else {
    await usernameField.fill(username);
    await passwordField.fill(password);
    await page.getByText("تایید", { exact: true }).first().click();
    // Close the one-time login exception immediately after the login submission.
    loginSubmissionAllowed = false;
    await page.waitForTimeout(6500);

    const stillOnLogin = /\/login(?:$|[?#])/i.test(page.url()) ||
      (await page.locator('input[type="password"]:visible').count()) > 0;

    if (stillOnLogin) {
      console.log("AUDIT_STATUS=login_not_completed");
      console.log(JSON.stringify({
        pagePath: new URL(page.url()).pathname,
        apiEvents,
        nonReadOnlyRequestsBlocked,
        noTradingActions: true
      }, null, 2));
    } else {
      const queue = [...primaryReadOnlyPaths];
      const visited = new Set();

      while (queue.length && visited.size < 22) {
        const path = queue.shift();
        if (visited.has(path) || !safePath(path)) continue;
        visited.add(path);

        try {
          if (new URL(page.url()).pathname !== path) {
            await page.goto(origin + path, { waitUntil: "domcontentloaded", timeout: 12000 });
          }
          await page.waitForTimeout(1800);

          if (/\/login(?:$|[?#])/i.test(page.url())) continue;

          const pageReport = await inspectPage(page, path);
          pageReports.push({
            path: pageReport.path,
            features: pageReport.features,
            visibleFieldTypes: pageReport.visibleFieldTypes,
            fieldPurposes: pageReport.fieldPurposes,
            visibleFieldCount: pageReport.visibleFieldCount,
            visibleDisabledFields: pageReport.visibleDisabledFields,
            tableCount: pageReport.tableCount,
            selectCount: pageReport.selectCount,
            formCount: pageReport.formCount,
            bodyTextLength: pageReport.bodyTextLength
          });

          for (const nextPath of pageReport.links) {
            if (!visited.has(nextPath) && !queue.includes(nextPath)) queue.push(nextPath);
          }
        } catch {
          pageReports.push({ path, inspection: "page_unavailable_or_navigation_failed" });
        }
      }

      console.log("AUDIT_STATUS=read_only_inspection_completed");
      console.log(JSON.stringify({
        pagesVisited: visited.size,
        pages: pageReports,
        apiEvents,
        allNonReadOnlyRequestsBlockedAfterLogin: true,
        nonReadOnlyRequestsBlocked,
        tradeButtonsClicked: false,
        ordersPlaced: false,
        depositsOrWithdrawalsRequested: false,
        screenshotsOrArtifactsSaved: false,
        balancesOrTransactionAmountsCollected: false,
        accountIdentifiersOrRawPageTextLogged: false,
        credentialValuesLogged: false
      }, null, 2));
    }
  }
} catch {
  console.log("AUDIT_STATUS=inspection_failed");
  console.log("NOTE=The browser could not complete the read-only inspection. Sensitive exception details were intentionally suppressed.");
  process.exitCode = 1;
} finally {
  if (context) await context.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
}
