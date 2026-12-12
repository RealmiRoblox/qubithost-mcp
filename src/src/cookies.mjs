// Cloudflare cookie support.
//
// QubitHost sits behind Cloudflare's managed challenge, so plain HTTP clients
// get a 403 challenge page. The browser the user already cleared has the
// cf_clearance cookie; we can decrypt it from the browser profile and reuse it.
//
// Cookies are cached in ~/.qubithost/cookies.json (mode 600) and refreshed from
// the browser profile when they stop working.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { copyFile, chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir, platform, tmpdir } from 'node:os';
import path from 'node:path';

const COOKIES_FILE = process.env.QUBITHOST_COOKIES_FILE || path.join(homedir(), '.qubithost', 'cookies.json');
const COOKIE_DB =
  process.env.QUBITHOST_BROWSER_COOKIES ||
  path.join(homedir(), 'Library/Application Support/Aside/Default/Cookies');
const KEYCHAIN_SERVICE = process.env.QUBITHOST_KEYCHAIN_SERVICE || 'Aside Safe Storage';
const KEYCHAIN_ACCOUNT = process.env.QUBITHOST_KEYCHAIN_ACCOUNT || 'Aside';
const BROWSER_UA =
  process.env.QUBITHOST_BROWSER_UA ||
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const DOMAIN_FILTER = 'qubithost';

let cached;

export async function loadCookies() {
  if (cached !== undefined) return cached;
  try {
    cached = JSON.parse(await readFile(COOKIES_FILE, 'utf8'));
  } catch {
    cached = null;
  }
  return cached;
}

export function cookieHeader(store) {
  if (!store?.cookies?.length) return null;
  return store.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

export function userAgent(store) {
  return store?.userAgent || BROWSER_UA;
}

/**
 * Decrypt the browser's QubitHost cookies and cache them.
 * Only supported on macOS with a Chromium-based browser profile available.
 */
export async function refreshCookies() {
  if (platform() !== 'darwin') {
    throw new Error('Automatic Cloudflare cookie refresh is only supported on macOS.');
  }
  let password;
  try {
    password = execFileSync('security', ['find-generic-password', '-w', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new Error(
      `Cannot read the browser cookie key from the macOS keychain (${KEYCHAIN_SERVICE}). ` +
        'Open the browser once and allow keychain access, or set QUBITHOST_COOKIES_FILE to a valid cookies.json.',
    );
  }

  const dir = await mkdtemp(path.join(tmpdir(), 'qh-cookies-'));
  const dbPath = path.join(dir, 'Cookies');
  await copyFile(COOKIE_DB, dbPath);

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db
    .prepare(
      `select host_key, name, encrypted_value, value, CAST(expires_utc AS TEXT) as expires_utc
       from cookies where host_key like '%${DOMAIN_FILTER}%'`,
    )
    .all();
  db.close();

  const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  const iv = Buffer.alloc(16, ' ');
  const chromeEpoch = 11644473600n;
  const nowChrome = (BigInt(Math.floor(Date.now() / 1000)) + chromeEpoch) * 1000000n;
  const cookies = [];
  let ua = BROWSER_UA;

  for (const row of rows) {
    if (BigInt(row.expires_utc) < nowChrome) continue;
    let value = row.value || '';
    if (!value) {
      try {
        const buf = Buffer.from(row.encrypted_value);
        if (buf.slice(0, 3).toString() !== 'v10') {
          value = buf.toString('utf8');
        } else {
          const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
          let out = Buffer.concat([decipher.update(buf.slice(3)), decipher.final()]);
          const pad = out[out.length - 1];
          if (pad > 0 && pad <= 16) out = out.slice(0, out.length - pad);
          const hostHash = crypto.createHash('sha256').update(row.host_key).digest();
          if (out.length > 32 && out.slice(0, 32).equals(hostHash)) out = out.slice(32);
          value = out.toString('utf8');
        }
      } catch {
        continue;
      }
    }
    cookies.push({ host: row.host_key, name: row.name, value });
  }

  if (!cookies.some((c) => c.name === 'cf_clearance')) {
    throw new Error(
      'No cf_clearance cookie found in the browser profile. Open https://vm.qubithost.biz in the browser once, then retry.',
    );
  }

  const store = { savedAt: new Date().toISOString(), userAgent: ua, cookies };
  await writeFile(COOKIES_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  await chmod(COOKIES_FILE, 0o600);
  cached = store;
  return store;
}
