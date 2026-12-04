/**
 * Visual smoke check for the themes (Step 7c). Local only, never in CI.
 *
 *   npm run theme:shots -w apps/web -- --url http://localhost:5173 --out ./theme-shots
 *   (optional) --base http://localhost:4173   an older build: its dark screens are compared pixel by pixel
 *
 * Needs the local API with AUTH_MODE=test and seeded users (the password is read from TEST_USER_PASSWORD and never
 * printed), and Chromium: `npx playwright install chromium`. Signing in writes LOGIN rows to the local audit log.
 * Screens: Login, Dashboard, Bookings, Booking Detail, Warranty Tracker, Settings, Dealer pending payments.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const url = arg('url', 'http://localhost:5173');
const base = arg('base', null);
const out = arg('out', './theme-shots');
const password = process.env.TEST_USER_PASSWORD;
if (!password) throw new Error('TEST_USER_PASSWORD is not set (run through the npm script, which reads ../../.env)');
const STAFF = arg('staff', 'admin@brightblu.com');
const DEALER = arg('dealer', 'dealer.aaryahonda@brightblu.com');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const FREEZE = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';

/** A browser context on `origin` with the theme choice saved the way the app saves it. */
async function open(origin, theme, email) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', colorScheme: 'dark', baseURL: origin });
  await ctx.addInitScript((t) => localStorage.setItem('bluops-theme', t), theme);
  if (email) {
    const r = await ctx.request.post('/api/v1/auth/login', { data: { email, password } });
    if (!r.ok()) throw new Error(`Sign-in failed for ${email}: ${r.status()}`);
  }
  return ctx;
}
async function shot(ctx, path, file) {
  const page = await ctx.newPage();
  await page.goto(path, { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: FREEZE });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
}

/** Every screen of one build in one theme. Returns the files by screen name. */
async function capture(origin, label, theme) {
  const files = {};
  const name = (screen) => (files[screen] = `${out}/${label}-${theme}-${screen}.png`);
  const anon = await open(origin, theme, null);
  await shot(anon, '/login', name('login'));
  await anon.close();

  const staff = await open(origin, theme, STAFF);
  const list = await (await staff.request.get('/api/v1/bookings?page=1')).json();
  const ref = list.items?.[0]?.publicId;
  await shot(staff, '/dashboard', name('dashboard'));
  await shot(staff, '/bookings', name('bookings'));
  if (ref) await shot(staff, `/bookings/${ref}`, name('booking-detail'));
  await shot(staff, '/warranty', name('warranty'));
  await shot(staff, '/settings', name('settings'));
  await staff.close();

  const dealer = await open(origin, theme, DEALER);
  await shot(dealer, '/dealer/pending', name('dealer-pending'));
  await dealer.close();
  return files;
}

/** Number of pixels that differ between two PNG files (compared on a canvas in the browser). */
async function pixelDiff(a, b) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const data = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
  const result = await page.evaluate(
    async ([x, y]) => {
      const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
      const [ia, ib] = await Promise.all([load(x), load(y)]);
      if (ia.width !== ib.width || ia.height !== ib.height) return { size: `${ia.width}x${ia.height} vs ${ib.width}x${ib.height}`, diff: -1, box: null };
      const px = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
      const da = px(ia), db = px(ib);
      let diff = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (let i = 0; i < da.length; i += 4) {
        if (da[i] !== db[i] || da[i + 1] !== db[i + 1] || da[i + 2] !== db[i + 2]) {
          diff++;
          const p = i / 4, xx = p % ia.width, yy = Math.floor(p / ia.width);
          if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy;
        }
      }
      return { size: `${ia.width}x${ia.height}`, diff, box: diff ? [x0, y0, x1, y1] : null };
    },
    [data(a), data(b)],
  );
  await ctx.close();
  return result;
}

const report = [];
const dark = await capture(url, 'new', 'dark');
const light = await capture(url, 'new', 'light');
report.push(`Screens: ${Object.keys(dark).join(', ')}`, `Light: ${Object.values(light).length} screenshots in ${out}`);
if (base) {
  const old = await capture(base, 'old', 'dark');
  for (const screen of Object.keys(old)) {
    const d = await pixelDiff(old[screen], dark[screen]);
    report.push(`dark ${screen.padEnd(16)} ${d.size.padEnd(12)} ${d.diff === 0 ? 'identical' : d.diff < 0 ? 'DIFFERENT SIZE' : `${d.diff} pixels differ, box ${JSON.stringify(d.box)}`}`);
  }
}
writeFileSync(`${out}/report.txt`, report.join('\n') + '\n');
console.log(report.join('\n'));
await browser.close();
