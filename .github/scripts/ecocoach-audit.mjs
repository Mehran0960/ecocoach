import { chromium } from "playwright";

const origin = "https://app.ecocoach.net";
const username = process.env.USERNAME;
const password = process.env.PASSWORD;

if (!username || !password) {
  console.log("AUDIT_STATUS=missing_required_repository_secrets");
  process.exit(1);
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  locale: "fa-IR",
  timezoneId: "Asia/Tehran",
});
const page = await context.newPage();
page.setDefaultTimeout(15000);

const redact = (value) => String(value ?? "")
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
  .replace(/\+?[0-9][0-9\s().-]{7,}[0-9]/g, "[phone]")
  .replace(/\d{3,}/g, "[number]")
  .replace(/\s+/g, " ")
  .trim()
  .slice(0, 70);

const safePathForReport = (path) => String(path).replace(/\d{3,}/g, "[id]");
const isUsefulLabel = (value) => /کیف پول|موجودی|سفارش|معاملات|تاریخچه|دارایی|بازار|پروفایل|حساب|خرید|فروش|قیمت|کارمزد|wallet|balance|order|trade|history|asset|market|profile|account|buy|sell|price|fee/i.test(String(value));
const unique = (items) => [...new Set(items.map(redact).filter((value) => value && isUsefulLabel(value)))].slice(0, 35);

const isSafeReadOnlyPath = (path) => {
  if (!path || !path.startsWith("/") || path.startsWith("//")) return false;
  if (/logout|signout|delete|withdraw|transfer|checkout|payment|deposit|cancel|confirm|submit|execute/i.test(path)) return false;
  return true;
};

async function visibleTexts(selector) {
  return await page.locator(selector).evaluateAll((els) =>
    els.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).map((el) => (el.innerText || el.getAttribute("aria-label") || "").trim())
      .filter(Boolean)
  );
}

async function collectLinks() {
  const values = await page.locator("a[href]").evaluateAll((els) => els.map((el) => ({
    text: (el.innerText || el.getAttribute("aria-label") || "").trim(),
    href: el.href
  })));
  const found = [];
  for (const item of values) {
    try {
      const u = new URL(item.href, origin);
      if (u.origin !== origin) continue;
      const path = u.pathname;
      if (!isSafeReadOnlyPath(path)) continue;
      found.push({ text: redact(item.text), path });
    } catch {}
  }
  return found.filter((x) => x.path);
}

async function inspectCurrentPage(path) {
  const headings = await visibleTexts("h1,h2,h3,[role=heading]");
  const controls = await visibleTexts("button,[role=button],[role=tab],[role=menuitem]");
  const labels = await visibleTexts("label,th");
  const links = await collectLinks();
  const fields = await page.locator("input,textarea,select").evaluateAll((els) =>
    els.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).map((el) => ({
      type: el.getAttribute("type") || el.tagName.toLowerCase(),
      name: el.getAttribute("name") || "",
      placeholder: el.getAttribute("placeholder") || "",
      ariaLabel: el.getAttribute("aria-label") || "",
      disabled: Boolean(el.disabled)
    }))
  );

  return {
    path,
    headings: unique(headings),
    controls: unique(controls),
    labels: unique(labels),
    fields: fields.slice(0, 25).map((f) => ({
      type: redact(f.type),
      name: redact(f.name),
      placeholder: redact(f.placeholder),
      ariaLabel: redact(f.ariaLabel),
      disabled: f.disabled
    })),
    links: links.slice(0, 40).map((link) => link.path)
  };
}

try {
  await page.goto(origin + "/login", { waitUntil: "domcontentloaded" });
  await page.locator('input[type="password"]').first().waitFor({ state: "visible" });

  const userInput = page.locator('input:visible:not([type="password"])').first();
  const passInput = page.locator('input[type="password"]:visible').first();

  await userInput.fill(username);
  await passInput.fill(password);

  // The only form submission in this script is the user's explicit login.
  // No trading, transfer, deposit, withdrawal, cancellation, or settings action is performed.
  const confirm = page.getByText("تایید", { exact: true }).first();
  await confirm.click();
  await page.waitForTimeout(7000);

  const stillOnLogin = /\/login(?:$|[?#])/.test(page.url()) ||
    (await page.locator('input[type="password"]:visible').count()) > 0;

  if (stillOnLogin) {
    console.log("AUDIT_STATUS=login_not_completed");
    console.log("NOTE=The site may require an additional verification step or the credentials may need attention. No further action was attempted.");
    process.exitCode = 0;
  } else {
    console.log("AUDIT_STATUS=authenticated_session_detected");
    const queue = [new URL(page.url()).pathname];
    const visited = new Set();
    const report = [];

    while (queue.length && visited.size < 25) {
      const path = queue.shift();
      if (visited.has(path) || !isSafeReadOnlyPath(path)) continue;
      visited.add(path);

      try {
        if (new URL(page.url()).pathname !== path) {
          await page.goto(origin + path, { waitUntil: "domcontentloaded" });
          await page.waitForTimeout(1200);
        }
        const item = await inspectCurrentPage(path);
        report.push(item);
        for (const link of item.links) {
          if (!visited.has(link.path) && !queue.includes(link.path)) queue.push(link.path);
        }
      } catch {
        report.push({ path, inspection: "page_unavailable_or_navigation_failed" });
      }
    }

    console.log("READ_ONLY_AUDIT_REPORT_BEGIN");
    const safeReport = report.map((item) => ({
      ...item,
      path: safePathForReport(item.path),
      links: (item.links || []).map(safePathForReport)
    }));
    console.log(JSON.stringify({
      pagesInspected: safeReport.length,
      pages: safeReport
    }, null, 2));
    console.log("READ_ONLY_AUDIT_REPORT_END");
    console.log("PRIVACY=No balances, account identifiers, transaction amounts, input values, cookies, tokens, screenshots, or credentials were collected or printed.");
  }
} catch {
  console.log("AUDIT_STATUS=inspection_failed");
  console.log("NOTE=The browser could not complete the login or page inspection. Sensitive exception details were intentionally suppressed.");
  process.exitCode = 1;
} finally {
  await context.close();
  await browser.close();
}
