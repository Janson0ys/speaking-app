// Opens a published copy of the app in Chrome at phone size and reports anything that is not healthy:
// errors, missing files, the home-screen icon files, and whether it still opens with the network off.
// usage: node tools/check-live.mjs https://<user>.github.io/speaking-app/ [screenshot.png]
import { chromium } from "@playwright/test";

const url = process.argv[2];
const picture = process.argv[3] ?? "screenshots/live.png";
if (!url || !url.endsWith("/")) {
  console.error("usage: node tools/check-live.mjs <url ending in /> [screenshot.png]");
  process.exit(2);
}

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "zh-CN" });
const page = await context.newPage();
const problems = [];
page.on("pageerror", (error) => problems.push(`page error: ${error}`));
page.on("console", (message) => message.type() === "error" && problems.push(`console error: ${message.text()} (${message.location().url})`));
page.on("response", (response) => response.status() >= 400 && problems.push(`${response.status()} ${response.url()}`));

const homeShows = () => page.getByRole("link", { name: "添加素材" }).isVisible();

try {
  await page.goto(url, { waitUntil: "networkidle" });
  if (!(await homeShows())) problems.push("the home screen did not appear");

  const found = await page.evaluate(async () => {
    const status = (href) => fetch(href).then((r) => r.status);
    const manifestUrl = document.querySelector('link[rel="manifest"]').href;
    const manifest = await fetch(manifestUrl).then((r) => r.json());
    const icons = [document.querySelector('link[rel="apple-touch-icon"]').href, ...manifest.icons.map((i) => new URL(i.src, manifestUrl).href)];
    const worker = await navigator.serviceWorker.ready;
    return {
      name: manifest.name,
      display: manifest.display,
      startsAt: new URL(manifest.start_url, manifestUrl).href,
      icons: await Promise.all(icons.map(async (href) => `${await status(href)} ${href}`)),
      offlineCopyCovers: worker.scope,
    };
  });
  console.log(found);
  if (found.startsAt !== url) problems.push(`the home-screen icon would open ${found.startsAt}, not ${url}`);
  if (found.offlineCopyCovers !== url) problems.push(`the offline copy covers ${found.offlineCopyCovers}, not ${url}`);
  for (const icon of found.icons) if (!icon.startsWith("200 ")) problems.push(`icon: ${icon}`);

  await page.goto(`${url}#/settings`);
  if (!(await page.getByLabel("当前使用").isVisible())) problems.push("the settings screen did not appear");
  await page.screenshot({ path: picture });

  // With the network off, the copy kept on the device has to be enough to open the app.
  await context.setOffline(true);
  await page.goto(url).catch((error) => problems.push(`offline: ${error.message.split("\n")[0]}`));
  if (!(await homeShows())) problems.push("the app did not open with the network off");
} finally {
  await browser.close();
}

if (problems.length) {
  console.error(`NOT HEALTHY: ${url}\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`healthy: ${url} (screenshot: ${picture})`);
