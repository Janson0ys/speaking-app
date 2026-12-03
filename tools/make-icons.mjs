// Renders the home-screen icons with the installed Chrome. Run: node tools/make-icons.mjs
import { chromium } from "@playwright/test";

const browser = await chromium.launch({ channel: "chrome" });
for (const size of [180, 192, 512]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(
    `<body style="margin:0;width:${size}px;height:${size}px;background:#111;display:grid;place-items:center">
       <div style="color:#fff;font:700 ${Math.round(size * 0.56)}px 'Microsoft YaHei',sans-serif;line-height:1">说</div>
     </body>`,
  );
  await page.screenshot({ path: `site/icons/icon-${size}.png` });
  await page.close();
}
await browser.close();
console.log("icons written to site/icons/");
