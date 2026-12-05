import { chromium } from "playwright";
import { estimateOneWaySwapCost, backtestMeanReversionRotation } from "../../src/swap-backtest.mjs";

const origin = "https://app.ecocoach.net";
const apiBase = "https://api.ecocoach.net/api";
const apiHost = "api.ecocoach.net";
const username = process.env.USERNAME;
const password = process.env.PASSWORD;

const assets = [
  "GOLD", "SILVER", "COPPER", "BRENT_OIL", "PLATINUM",
  "COIN_EMAMI", "TETHER", "BITCOIN", "ETHEREUM"
];

function sanitizePath(pathname) {
  return pathname
    .replace(/\/[0-9]+(?=\/|$)/g, "/[id]")
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{20,}(?=\/|$)/gi, "/[id]")
    .slice(0, 150);
}

function shapeOnly(data) {
  if (Array.isArray(data)) {
    return {
      type: "array",
      itemKeys: data.length && data[0] && typeof data[0] === "object"
        ? Object.keys(data[0]).slice(0, 40)
        : []
    };
  }
  if (!data || typeof data !== "object") return { type: typeof data };
  const arrays = [];
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      arrays.push({
        key: key.slice(0, 50),
        itemKeys: value.length && value[0] && typeof value[0] === "object"
          ? Object.keys(value[0]).slice(0, 40)
          : []
      });
    }
  }
  return { type: "object", keys: Object.keys(data).slice(0, 60), arrays: arrays.slice(0, 20) };
}

function optionsShape(data) {
  const postFields = data?.actions?.POST ?? data?.actions?.post ?? {};
  const fields = Object.entries(postFields).map(([name, meta]) => ({
    name,
    type: meta?.type ?? null,
    required: meta?.required ?? null,
    readOnly: meta?.read_only ?? meta?.readOnly ?? null,
    choices: Array.isArray(meta?.choices) ? meta.choices.map(choice =>
      typeof choice === "object" ? choice.display_name ?? choice.value ?? choice.label ?? "choice" : String(choice)
    ).slice(0, 30) : []
  }));
  return {
    topLevelKeys: data && typeof data === "object" ? Object.keys(data).slice(0, 30) : [],
    postFields: fields.slice(0, 40)
  };
}

function summarizeOrderBook(data) {
  const bids = Array.isArray(data?.buy_orders) ? data.buy_orders : [];
  const asks = Array.isArray(data?.sell_orders) ? data.sell_orders : [];
  const bestBid = bids.length ? Number(bids[0].price) : null;
  const bestAsk = asks.length ? Number(asks[0].price) : null;
  const spreadPct = Number.isFinite(bestBid) && Number.isFinite(bestAsk) && bestAsk > 0
    ? ((bestAsk - bestBid) / bestAsk) * 100
    : null;
  const bidDepth5 = bids.slice(0, 5).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  const askDepth5 = asks.slice(0, 5).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  return {
    bidLevels: bids.length,
    askLevels: asks.length,
    bestBid: Number.isFinite(bestBid) ? bestBid : null,
    bestAsk: Number.isFinite(bestAsk) ? bestAsk : null,
    spreadPct: Number.isFinite(spreadPct) ? Number(spreadPct.toFixed(4)) : null,
    top5BidQuantity: Number(bidDepth5.toFixed(8)),
    top5AskQuantity: Number(askDepth5.toFixed(8))
  };
}

async function apiGet(path, token, method = "GET") {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      "Accept": "application/json",
      "Authorization": `Bearer ${token}`
    },
    redirect: "error",
    cache: "no-store"
  });
  const contentType = (response.headers.get("content-type") || "").split(";")[0];
  let data = null;
  if (contentType.includes("json")) {
    try { data = await response.json(); } catch {}
  }
  return { status: response.status, allow: response.headers.get("allow"), contentType, data };
}

async function readOnlyAccountAndMarketAudit(token) {
  const results = [];
  const accountPaths = [
    "/auth/profile/",
    "/auth/sessions/",
    "/wallet/",
    "/wallet/conversions/",
    "/trading/orders/list/?limit=20&skip=0",
    "/trading/trades/?limit=20&skip=0"
  ];

  for (const path of accountPaths) {
    try {
      const result = await apiGet(path, token);
      results.push({
        path: sanitizePath(path.split("?")[0]),
        method: "GET",
        status: result.status,
        dataShape: shapeOnly(result.data)
      });
    } catch {
      results.push({ path: sanitizePath(path.split("?")[0]), method: "GET", status: "request_failed" });
    }
  }

  const publicPrices = [];
  for (const quote of ["IRT", "TETHER"]) {
    try {
      const path = quote === "IRT" ? "/trading/prices/" : "/trading/prices/?quote_currency=TETHER";
      const result = await apiGet(path, token);
      const rows = Array.isArray(result.data) ? result.data : [];
      for (const row of rows) {
        const lastPrice = Number(row.last_price);
        const volume = Number(row.volume_24h);
        publicPrices.push({
          asset: String(row.asset_type ?? "").slice(0, 30),
          quoteCurrency: String(row.quote_currency ?? quote).slice(0, 10),
          lastPrice: Number.isFinite(lastPrice) ? lastPrice : null,
          change24hPct: Number.isFinite(Number(row.price_change_percent_24h))
            ? Number(row.price_change_percent_24h) : null,
          volume24h: Number.isFinite(volume) ? volume : null,
          lastTradeTime: row.last_trade_time ?? null
        });
      }
      results.push({
        path: sanitizePath("/trading/prices/"),
        quoteCurrency: quote,
        method: "GET",
        status: result.status,
        rows: rows.length
      });
    } catch {
      results.push({ path: "/trading/prices/", quoteCurrency: quote, method: "GET", status: "request_failed" });
    }
  }

  const orderBooks = [];
  for (const asset of assets) {
    for (const quote of ["IRT", "TETHER"]) {
      if (asset === "TETHER" && quote === "TETHER") continue;
      const path = `/trading/order-book/${asset}/?quote_currency=${quote}`;
      try {
        const result = await apiGet(path, token);
        orderBooks.push({
          asset,
          quoteCurrency: quote,
          status: result.status,
          ...(result.status === 200 ? summarizeOrderBook(result.data) : {})
        });
      } catch {
        orderBooks.push({ asset, quoteCurrency: quote, status: "request_failed" });
      }
    }
  }

  const historicalBacktests = [];
  const historicalData = [];
  const candidatePairs = [
    ["BITCOIN", "ETHEREUM"],
    ["BITCOIN", "BRENT_OIL"],
    ["ETHEREUM", "BRENT_OIL"]
  ];
  const candleCache = new Map();

  for (const asset of [...new Set(candidatePairs.flat())]) {
    try {
      const result = await apiGet(`/trading/ohlc/${asset}/?timeframe=1d&count_back=180&quote_currency=TETHER`, token);
      const rows = Array.isArray(result.data?.results) ? result.data.results : [];
      candleCache.set(asset, rows);
      historicalData.push({
        asset,
        quoteCurrency: "TETHER",
        timeframe: "1d",
        status: result.status,
        candleCount: rows.length,
        firstTimestamp: rows.length ? rows[rows.length - 1].timestamp : null,
        lastTimestamp: rows.length ? rows[0].timestamp : null
      });
    } catch {
      candleCache.set(asset, []);
      historicalData.push({ asset, quoteCurrency: "TETHER", timeframe: "1d", status: "request_failed", candleCount: 0 });
    }
  }

  for (const [assetA, assetB] of candidatePairs) {
    const bookA = orderBooks.find(item => item.asset === assetA && item.quoteCurrency === "TETHER");
    const bookB = orderBooks.find(item => item.asset === assetB && item.quoteCurrency === "TETHER");
    if (bookA?.status !== 200 || bookB?.status !== 200 ||
        !bookA.bestBid || !bookA.bestAsk || !bookB.bestBid || !bookB.bestAsk) {
      historicalBacktests.push({ pair: `${assetA}/${assetB}`, status: "no_two_sided_order_book" });
      continue;
    }

    try {
      const swapCost = estimateOneWaySwapCost({
        assetAOrderBook: bookA,
        assetBOrderBook: bookB,
        feeA: 0.005,
        feeB: 0.005
      });
      const result = backtestMeanReversionRotation({
        candlesA: candleCache.get(assetA) || [],
        candlesB: candleCache.get(assetB) || [],
        swapCost,
        lookback: 20,
        zThreshold: 1.5
      });
      historicalBacktests.push({
        pair: `${assetA}/${assetB}`,
        quoteCurrency: "TETHER",
        costBasis: "current top-of-book spread proxy plus 0.5% fee per leg",
        historicalSpreadDataAvailable: false,
        ...result
      });
    } catch {
      historicalBacktests.push({ pair: `${assetA}/${assetB}`, status: "backtest_failed" });
    }
  }

  const optionSchemas = [];
  for (const path of [
    "/trading/orders/",
    "/wallet/convert/bullion-to-raw/",
    "/wallet/convert/raw-to-bullion/"
  ]) {
    try {
      const result = await apiGet(path, token, "OPTIONS");
      optionSchemas.push({
        path: sanitizePath(path),
        method: "OPTIONS",
        status: result.status,
        allow: result.allow,
        ...(result.data ? optionsShape(result.data) : {})
      });
    } catch {
      optionSchemas.push({ path: sanitizePath(path), method: "OPTIONS", status: "request_failed" });
    }
  }

  return { accountEndpoints: results, publicPrices, orderBooks, optionSchemas, historicalData, historicalBacktests };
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
  let loginPayload = null;
  let accessToken = null;
  let loginResponseMeta = null;
  let loginPayloadKeys = [];
  const blockedRequests = [];
  const apiEvents = [];

  await context.route("**/*", async route => {
    const request = route.request();
    const method = request.method().toUpperCase();
    const url = new URL(request.url());

    if (["GET", "HEAD", "OPTIONS"].includes(method)) {
      await route.continue();
      return;
    }

    const exactLogin =
      loginSubmissionAllowed &&
      method === "POST" &&
      url.hostname === apiHost &&
      url.pathname === "/api/auth/login-password/";

    if (exactLogin) {
      try {
        // Capture the exact form payload in memory. The browser request is aborted;
        // the same official login endpoint is called once from Node after the click.
        loginPayload = request.postDataJSON();
        loginPayloadKeys = loginPayload && typeof loginPayload === "object"
          ? Object.keys(loginPayload).slice(0, 20)
          : [];
      } catch {}
      loginSubmissionAllowed = false;
      await route.abort();
      return;
    }

    if (blockedRequests.length < 50) {
      blockedRequests.push({
        host: url.hostname === apiHost ? apiHost : url.hostname === new URL(origin).hostname ? "app.ecocoach.net" : "external",
        path: sanitizePath(url.pathname),
        method
      });
    }
    await route.abort();
  });

  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("console", () => {});
  page.on("pageerror", () => {});
  page.on("requestfailed", () => {});

  page.on("response", async response => {
    try {
      const url = new URL(response.url());
      if (url.hostname !== apiHost || !url.pathname.startsWith("/api/")) return;
      const method = response.request().method().toUpperCase();
      const path = sanitizePath(url.pathname);

      if (path === "/api/auth/login-password/" && method === "POST") {
        try {
          const data = await response.json();
          loginResponseMeta = {
            status: response.status(),
            keys: data && typeof data === "object" ? Object.keys(data).slice(0, 20) : []
          };
          if (response.status() === 200 && typeof data.access_token === "string") {
            accessToken = data.access_token;
          }
        } catch {
          loginResponseMeta = { status: response.status(), keys: [] };
        }
        return;
      }

      if (apiEvents.length < 100) {
        apiEvents.push({
          path,
          method,
          status: response.status(),
          contentType: (response.headers()["content-type"] || "").split(";")[0].slice(0, 40)
        });
      }
    } catch {}
  });

  await page.goto(origin + "/login", { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(8000);
  const usernameField = page.locator('input:visible:not([type="password"])').first();
  const passwordField = page.locator('input[type="password"]:visible').first();
  await passwordField.waitFor({ state: "visible", timeout: 12000 }).catch(() => {});

  if (!(await passwordField.count()) || !(await usernameField.count())) {
    console.log("AUDIT_STATUS=login_form_unavailable");
    console.log(JSON.stringify({
      path: new URL(page.url()).pathname,
      inputCount: await page.locator("input").count(),
      loginPayloadKeys,
      loginResponseMeta,
      apiEvents
    }, null, 2));
    process.exitCode = 1;
  } else {
    await usernameField.fill(username);
    await passwordField.fill(password);
    await page.getByText("تایید", { exact: true }).first().click();
    await page.waitForTimeout(1200);
    loginSubmissionAllowed = false;

    if (loginPayload) {
      try {
        const loginResponse = await fetch(`${apiBase}/auth/login-password/`, {
          method: "POST",
          headers: { "Accept": "application/json", "Content-Type": "application/json" },
          body: JSON.stringify(loginPayload),
          redirect: "error"
        });
        let loginData = null;
        try { loginData = await loginResponse.json(); } catch {}
        loginResponseMeta = {
          status: loginResponse.status,
          keys: loginData && typeof loginData === "object" ? Object.keys(loginData).slice(0, 20) : []
        };
        if (loginResponse.status === 200 && typeof loginData?.access_token === "string") {
          accessToken = loginData.access_token;
        }
      } catch {
        loginResponseMeta = { status: "request_failed", keys: [] };
      }
    }
    // Drop the credential-bearing payload as soon as the authenticated token is obtained.
    loginPayload = null;

    if (!accessToken) {
      console.log("AUDIT_STATUS=login_token_not_received");
      console.log(JSON.stringify({
        loginPayloadKeys,
        loginResponseMeta,
        currentPath: new URL(page.url()).pathname,
        apiEvents,
        blockedRequests: blockedRequests.slice(0, 30)
      }, null, 2));
      process.exitCode = 1;
    } else {
      const audit = await readOnlyAccountAndMarketAudit(accessToken);
      accessToken = null;
      console.log("AUDIT_STATUS=authenticated_api_read_only_audit_completed");
      console.log(JSON.stringify({
        loginPayloadKeys,
        loginResponseMeta,
        apiEvents,
        blockedRequests: blockedRequests.slice(0, 30),
        ...audit,
        allPostPutPatchDeleteRequestsBlockedExceptLogin: true,
        noTradingOrWalletMutationAttempted: true,
        credentialsOrTokensLogged: false,
        walletBalancesOrPrivateTransactionValuesLogged: false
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
