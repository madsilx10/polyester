// polyester.js — farmer Polyester Testnet (jalan di Termux)
// File yang dibutuhkan di folder yang sama:
//   wallet.txt   -> 31 private key EVM lu, 1 per baris (format sama kayak script lain)
//   akun.txt     -> 31 akun X, format sama kayak dow.js (2 baris per akun: auth_token, ct0; pisah baris kosong)
//                   Wallet i <-> akun X i (akun 1 ikut).
// Install: npm install
// Run: node polyester.js
import fs from 'node:fs';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { PolyesterBrowserClient, POLYESTER_TESTNET_ENVIRONMENT } from '@polyester/sdk';
import { createPolyesterAccountSigner } from '@polyester/sdk/account-signer';
import { privateKeyToAccount } from 'viem/accounts';

const POST_ID = '2127046170065440825'; // post giveaway @polyester
const PAIR = 'BTC-USDT';
const X_BEARER = 'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const todayUTC = () => new Date().toISOString().slice(0, 10);

// ---------- load files ----------
function loadWallets() {
  const lines = fs.readFileSync('wallet.txt', 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return lines.map((pk, i) => ({ n: i + 1, privateKey: pk.startsWith('0x') ? pk : '0x' + pk }));
}
function loadXAccounts() {
  const blocks = fs.readFileSync('akun.txt', 'utf8').split(/\r?\n\s*\r?\n/);
  const out = [];
  for (const b of blocks) {
    const lines = b.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (lines.length >= 2) out.push({ auth_token: lines[0], ct0: lines[1] });
  }
  return out;
}
function loadState() {
  try { return JSON.parse(fs.readFileSync('state.json', 'utf8')); } catch { return {}; }
}
function saveState(s) {
  fs.writeFileSync('state.json', JSON.stringify(s, null, 2));
}

// ---------- X helpers ----------
function xHeaders(x) {
  return {
    Authorization: `Bearer ${X_BEARER}`,
    'x-csrf-token': x.ct0,
    'x-twitter-client-language': 'en',
    'x-twitter-active-user': 'yes',
    'x-twitter-auth-type': 'OAuth2Session',
    Cookie: `auth_token=${x.auth_token}; ct0=${x.ct0}`,
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
  };
}

// ---------- x-client-transaction-id (port dari twikit) ----------
// crypto di-import di atas (ESM)
function floatToHex(x) {
  const result = [];
  let quotient = Math.trunc(x);
  let fraction = x - quotient;
  while (quotient > 0) {
    quotient = Math.trunc(x / 16);
    const remainder = Math.trunc(x - quotient * 16);
    result.unshift(remainder > 9 ? String.fromCharCode(remainder + 55) : String(remainder));
    x = quotient;
  }
  if (fraction === 0) return result.join('');
  result.push('.');
  while (fraction > 0) {
    fraction *= 16;
    const integer = Math.trunc(fraction);
    fraction -= integer;
    result.push(integer > 9 ? String.fromCharCode(integer + 55) : String(integer));
  }
  return result.join('');
}
const txIsOdd = (n) => (n % 2 ? -1.0 : 0.0);
const txSolve = (value, min, max, rounding) => {
  const r = (value * (max - min)) / 255 + min;
  return rounding ? Math.floor(r) : Math.round(r * 100) / 100;
};
const txInterpolate = (from, to, f) => from.map((v, i) => v * (1 - f) + to[i] * f);
const txRotMatrix = (deg) => {
  const rad = (deg * Math.PI) / 180;
  return [Math.cos(rad), -Math.sin(rad), Math.sin(rad), Math.cos(rad)];
};
class TxCubic {
  constructor(curves) { this.curves = curves; }
  static calculate(a, b, m) { return 3 * a * (1 - m) * (1 - m) * m + 3 * b * (1 - m) * m * m + m * m * m; }
  getValue(time) {
    let startGradient = 0, endGradient = 0, mid = 0;
    const c = this.curves;
    if (time <= 0) {
      if (c[0] > 0) startGradient = c[1] / c[0];
      else if (c[1] === 0 && c[2] > 0) startGradient = c[3] / c[2];
      return startGradient * time;
    }
    if (time >= 1) {
      if (c[2] < 1) endGradient = (c[3] - 1) / (c[2] - 1);
      else if (c[2] === 1 && c[0] < 1) endGradient = (c[1] - 1) / (c[0] - 1);
      return 1 + endGradient * (time - 1);
    }
    let s = 0, e = 1.0;
    while (s < e) {
      mid = (s + e) / 2;
      const xEst = TxCubic.calculate(c[0], c[2], mid);
      if (Math.abs(time - xEst) < 0.00001) return TxCubic.calculate(c[1], c[3], mid);
      if (xEst < time) s = mid; else e = mid;
    }
    return TxCubic.calculate(c[1], c[3], mid);
  }
}
function txAnimate(frames, targetTime) {
  const fromColor = [...frames.slice(0, 3), 1].map(Number);
  const toColor = [...frames.slice(3, 6), 1].map(Number);
  const toRot = [txSolve(Number(frames[6]), 60.0, 360.0, true)];
  const curves = frames.slice(7).map((v, i) => txSolve(Number(v), txIsOdd(i), 1.0, false));
  const val = new TxCubic(curves).getValue(targetTime);
  const color = txInterpolate(fromColor, toColor, val).map((v) => (v > 0 ? v : 0));
  const rotation = txInterpolate([0.0], toRot, val);
  const matrix = txRotMatrix(rotation[0]);
  const strArr = color.slice(0, -1).map((v) => Math.round(v).toString(16));
  for (const value of matrix) {
    let rounded = Math.round(value * 100) / 100;
    if (rounded < 0) rounded = -rounded;
    const hex = floatToHex(rounded);
    strArr.push(hex.startsWith('.') ? `0${hex}`.toLowerCase() : hex ? hex : '0');
  }
  strArr.push('0', '0');
  return strArr.join('').replace(/[.-]/g, '');
}
const txCache = new Map();
const FALLBACK_INDICES = [36, 7, 29, 36]; // dari ondemand.s b7491b1b81e1441b (2026-11-24); bisa berubah kalau X deploy ulang

async function fetchHomeUA(x, ua) {
  const headers = { Cookie: `auth_token=${x.auth_token}; ct0=${x.ct0}`, 'User-Agent': ua };
  let home = await (await fetch('https://x.com/', { headers, redirect: 'follow' })).text();
  const formMatch = home.match(/<form[^>]*action="(https:\/\/x\.com\/x\/migrate)"[^>]*>([\s\S]*?)<\/form>/);
  if (formMatch) {
    const params = new URLSearchParams();
    for (const inp of formMatch[2].matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)) params.set(inp[1], inp[2]);
    home = await (await fetch(`${formMatch[1]}/?mx=2`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(), redirect: 'follow',
    })).text();
  }
  return { home, headers };
}

async function fetchHome(x) {
  return fetchHomeUA(x, 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36');
}

function findOndemandHash(home) {
  const odOld = home.match(/['"]ondemand\.s['"]:\s*['"](\w*)['"]/);
  if (odOld) return odOld[1];
  const cid = home.match(/(\d+):["']ondemand\.s["']/);
  if (cid) {
    const hm = home.match(new RegExp(`${cid[1]}:["']([a-z0-9]+)["']`, 'g'));
    const hashes = (hm || []).map((s) => s.split(/["']/)[1]).filter((h) => h !== 'ondemand.s');
    if (hashes[0]) return hashes[0];
  }
  return null;
}

async function initTx(x) {
  if (txCache.has(x.auth_token)) return txCache.get(x.auth_token);
  let { home, headers } = await fetchHome(x);
  let odHash = findOndemandHash(home);
  if (!odHash) {
    // Cadangan 1: cari di bundle main.js
    const mainMatch = home.match(/https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/main\.[a-z0-9]+\.js/);
    if (mainMatch) {
      const mainText = await (await fetch(mainMatch[0], { headers })).text();
      odHash = findOndemandHash(mainText);
    }
  }
  if (!odHash) {
    // Cadangan 2: X kadang ngasih halaman lite tanpa chunk map. Coba UA desktop.
    const desk = await fetchHomeUA(x, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36');
    odHash = findOndemandHash(desk.home);
    if (odHash) { home = desk.home; }
  }
  let indices;
  if (odHash) {
    const odText = await (await fetch(`https://abs.twimg.com/responsive-web/client-web/ondemand.s.${odHash}a.js`, { headers })).text();
    indices = [...odText.matchAll(/\(\w\[(\d{1,2})\],\s*16\)/g)].map((m) => Number(m[1]));
    if (!indices.length) indices = FALLBACK_INDICES;
  } else {
    indices = FALLBACK_INDICES;
  }
  const keyMatch = home.match(/name="twitter-site-verification" content="([^"]+)"/);
  if (!keyMatch) throw new Error('verification key tidak ketemu');
  const keyBytes = [...Buffer.from(keyMatch[1], 'base64')];
  const frameBlocks = [...home.matchAll(/<svg[^>]*id="loading-x-anim-\d+"[^>]*>([\s\S]*?)<\/svg>/g)].map((m) => m[1]);
  if (!frameBlocks.length) throw new Error('frames tidak ketemu');
  const block = frameBlocks[keyBytes[5] % 4];
  const ds = [...block.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]);
  const d = (ds[1] || ds[0] || '').slice(9);
  const arr = d.split('C').map((item) => item.replace(/[^\d]+/g, ' ').trim().split(/\s+/).filter(Boolean).map(Number));
  const rowIndex = keyBytes[indices[0]] % 16;
  const frameTime = indices.slice(1).reduce((a, i) => a * (keyBytes[i] % 16), 1);
  const animationKey = txAnimate(arr[rowIndex], frameTime / 4096);
  const tx = { keyBytes, animationKey };
  txCache.set(x.auth_token, tx);
  return tx;
}
function genTxId(tx, method, path) {
  const timeNow = Math.floor((Date.now() - 1682924400000) / 1000);
  const timeBytes = [0, 1, 2, 3].map((i) => (timeNow >> (i * 8)) & 0xff);
  const hash = crypto.createHash('sha256').update(`${method}!${path}!${timeNow}obfiowerehiring${tx.animationKey}`).digest();
  const bytesArr = [...tx.keyBytes, ...timeBytes, ...hash.slice(0, 16), 3];
  const rand = crypto.randomInt(0, 256);
  return Buffer.from([rand, ...bytesArr.map((b) => b ^ rand)]).toString('base64').replace(/=+$/, '');
}

// Auto-post tweet pakai cookies X. Return URL tweet atau null kalau gagal.

async function xMe(x) {
  const tx = await initTx(x);
  const path = '/i/api/1.1/account/verify_credentials.json';
  const r = await fetch(`https://x.com${path}`, { headers: { ...xHeaders(x), 'x-client-transaction-id': genTxId(tx, 'GET', path) } });
  const d = await r.json().catch(() => ({}));
  if (!d.screen_name) throw new Error(`verify_credentials ${r.status}: ${JSON.stringify(d).slice(0, 160)}`);
  return { handle: d.screen_name, bio: d.description || '' };
}

async function xPostV11(x, path, form) {
  const tx = await initTx(x);
  const txId = genTxId(tx, 'POST', path);
  const r = await fetch(`https://x.com${path}`, {
    method: 'POST',
    headers: {
      ...xHeaders(x),
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-client-transaction-id': txId,
      Origin: 'https://x.com',
      Referer: 'https://x.com/home',
    },
    body: new URLSearchParams(form).toString(),
  });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, data: d };
}

async function xSetBio(x, bio) {
  const { status, data } = await xPostV11(x, '/i/api/1.1/account/update_profile.json', { description: bio });
  if (status !== 200) throw new Error(`update_profile ${status}: ${JSON.stringify(data).slice(0, 160)}`);
}

async function xLike(x) {
  const { status, data } = await xPostV11(x, '/i/api/1.1/favorites/create.json', { id: POST_ID });
  if (status !== 200) throw new Error(`like ${status}: ${JSON.stringify(data).slice(0, 160)}`);
}

async function xRepost(x) {
  const { status, data } = await xPostV11(x, `/i/api/1.1/statuses/retweet/${POST_ID}.json`, {});
  if (status !== 200) throw new Error(`repost ${status}: ${JSON.stringify(data).slice(0, 160)}`);
}

const TWEET_FEATURES = {
  premium_content_api_read_enabled: false,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  responsive_web_grok_analyze_button_fetch_trends_enabled: false,
  responsive_web_grok_analyze_post_followups_enabled: false,
  responsive_web_jetfuel_frame: false,
  responsive_web_grok_share_attachment_enabled: false,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  tweet_awards_web_tipping_enabled: false,
  responsive_web_grok_show_grok_translated_post: false,
  responsive_web_grok_analysis_button_from_backend: true,
  creator_subscriptions_quote_tweet_preview_enabled: false,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  profile_label_improvements_pcf_label_in_post_enabled: true,
  rweb_tipjar_consumption_enabled: true,
  verified_phone_label_enabled: false,
  articles_preview_enabled: true,
  rweb_video_timestamps_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  responsive_web_grok_image_annotation_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_enhance_cards_enabled: false,
};

async function xReply(x, text) {
  const body = {
    variables: {
      tweet_text: text,
      reply: { in_reply_to_tweet_id: POST_ID, exclude_reply_user_ids: [] },
      dark_request: false,
      media: { media_entities: [], possibly_sensitive: false },
      semantic_annotation_ids: [],
    },
    features: TWEET_FEATURES,
    queryId: 'SoVnbfCycZ7fERGCwpZkYA',
  };
  const tx = await initTx(x);
  const txId = genTxId(tx, 'POST', '/i/api/graphql/SoVnbfCycZ7fERGCwpZkYA/CreateTweet');
  const r = await fetch('https://x.com/i/api/graphql/SoVnbfCycZ7fERGCwpZkYA/CreateTweet', {
    method: 'POST',
    headers: { ...xHeaders(x), 'Content-Type': 'application/json', 'x-client-transaction-id': txId, Origin: 'https://x.com', Referer: 'https://x.com/compose/post' },
    body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  const id = d?.data?.create_tweet?.tweet_results?.result?.rest_id;
  if (!id) throw new Error(`reply ${r.status}: ${JSON.stringify(d).slice(0, 200)}`);
  return id;
}

// ---------- Polyester ----------
const BROWSER_UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
function browserFetch(url, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has('User-Agent')) headers.set('User-Agent', BROWSER_UA);
  if (!headers.has('Accept-Language')) headers.set('Accept-Language', 'en-US,en;q=0.9');
  return fetch(url, { ...init, headers });
}
function errText(e) {
  const parts = [e?.code, e?.name, e?.message].filter(Boolean).join(' | ');
  const cause = e?.cause ? ` <- ${e.cause?.code || ''} ${e.cause?.message || e.cause}` : '';
  return (parts + cause).slice(0, 300);
}
async function polyesterLogin(w) {
  const owner = privateKeyToAccount(w.privateKey);
  const environment = POLYESTER_TESTNET_ENVIRONMENT;
  const { accountAddress } = createPolyesterAccountSigner({ environment, owner });
  const accountSigner = {
    environmentFingerprint: environment.fingerprint,
    accountAddress,
    ownerAddress: owner.address,
    signMessage: (message) => owner.signMessage({ message }),
  };
  const client = new PolyesterBrowserClient({ environment, accountSigner, fetch: browserFetch });
  const res = await client.auth.login({ provider: 'other', uri: 'https://testnet.polyester.com' });
  try { await client.auth.acceptTerms(); } catch {}
  return { client, username: res.username, accountId: res.accountId };
}

async function connectX(client, x, st) {
  // sudah verified?
  try {
    const cur = await client.socialVerification.get({ provider: 'twitter' });
    const v = cur?.verification ?? cur;
    if (v?.status === 'verified') { st.verified = true; return 'sudah verified'; }
  } catch {}
  const me = await xMe(x);
  st.xHandle = me.handle;
  if (st.origBio === undefined) st.origBio = me.bio;
  const start = await client.socialVerification.start({ provider: 'twitter', handle: me.handle });
  const code = start.challengeCode;
  if (!code) throw new Error('challengeCode kosong');
  await xSetBio(x, code);
  await sleep(3000);
  await client.socialVerification.markReady({ provider: 'twitter' });
  for (let i = 0; i < 18; i++) {
    await sleep(10000);
    const cur = await client.socialVerification.get({ provider: 'twitter' });
    const v = cur?.verification ?? cur;
    if (v?.status === 'verified') {
      st.verified = true;
      try { await xSetBio(x, st.origBio || ''); } catch {}
      return 'verified';
    }
    if (v?.status === 'failed' || v?.status === 'expired') {
      try { await xSetBio(x, st.origBio || ''); } catch {}
      throw new Error(`verifikasi ${v.status}: ${v.lastError || ''}`);
    }
  }
  throw new Error('verifikasi timeout (bio belum dibalikin, cek manual)');
}

async function claimDaily(client, st) {
  const status = await client.claims.getDailyClaimStatus();
  if (status.state === 'claimed') { st.lastClaimDay = todayUTC(); return 'sudah claim hari ini'; }
  if (status.state !== 'available') return `state=${status.state}`;
  await client.claims.claimDailyReward();
  for (let i = 0; i < 12; i++) {
    await sleep(5000);
    const s2 = await client.claims.getDailyClaimStatus();
    if (s2.state === 'claimed') { st.lastClaimDay = todayUTC(); return 'claimed'; }
  }
  return 'claim terkirim, status belum claimed';
}

async function tradeOnce(client, st) {
  await client.catalog.ensureReady();
  const symbolId = client.catalog.market.requireSymbolIdByPairSymbol(PAIR);
  const c = client.catalog.orders.getSpotOrderConstraints(PAIR);
  const band = await client.marketData.getPriceBand({ symbolId });
  const price = parseFloat(band.referencePrice);
  if (!price) throw new Error('referencePrice kosong');
  let qty = Math.max(parseFloat(c.minQtyBase), (parseFloat(c.minNotionalQuote) * 1.5) / price);
  const step = parseFloat(c.stepSize);
  qty = Math.ceil(qty / step) * step;
  const dec = (String(c.stepSize).split('.')[1] || '').length;
  const qtyStr = qty.toFixed(dec);
  const res = await client.orders.create({ symbolId, side: 'buy', qty: qtyStr, execution: { type: 'market_ioc' } });
  st.lastTradeDay = todayUTC();
  return `order ${res.orderId} qty ${qtyStr} ${PAIR}`;
}

async function entryX(x, st) {
  if (!st.username) throw new Error('username Polyester belum ada (jalanin setup dulu)');
  await xLike(x); await sleep(2000);
  await xRepost(x); await sleep(2000);
  const rid = await xReply(x, st.username);
  st.entered = true;
  return `reply ${rid}`;
}

// ---------- runner ----------
async function runAccount(n, w, x, mode, state) {
  const st = state[n] || (state[n] = {});
  const tag = `[${n}]`;
  if (mode === 'cek') {
    try {
      const hr = await browserFetch('https://api.testnet.polyester.com/v1/health');
      const ht = (await hr.text()).slice(0, 120).replace(/\s+/g, ' ');
      console.log(`${tag} health: HTTP ${hr.status} ${ht}`);
    } catch (e) {
      console.log(`${tag} health GAGAL: ${errText(e)}`);
    }
    const { client, username, accountId } = await polyesterLogin(w);
    st.username = username; st.accountId = accountId;
    let vstat = '?';
    try {
      const cur = await client.socialVerification.get({ provider: 'twitter' });
      vstat = (cur?.verification ?? cur)?.status || 'belum mulai';
    } catch (e) { vstat = 'belum mulai'; }
    const cs = await client.claims.getDailyClaimStatus();
    console.log(`${tag} login OK | username=${username} | X=${vstat} | claim=${cs.state}`);
    return;
  }
  if (mode === 'setup' || mode === 'semua') {
    const { client, username, accountId } = await polyesterLogin(w);
    st.username = username; st.accountId = accountId;
    console.log(`${tag} login OK (${username})`);
    const r = await connectX(client, x, st);
    console.log(`${tag} connect X: ${r} (@${st.xHandle || '?'})`);
    if (mode === 'semua') {
      console.log(`${tag} claim: ${await claimDaily(client, st)}`);
      console.log(`${tag} trade: ${await tradeOnce(client, st)}`);
      console.log(`${tag} entry: ${await entryX(x, st)}`);
    }
    return;
  }
  if (mode === 'claimtrade') {
    const { client, username } = await polyesterLogin(w);
    st.username = username;
    console.log(`${tag} claim: ${await claimDaily(client, st)}`);
    console.log(`${tag} trade: ${await tradeOnce(client, st)}`);
    return;
  }
  if (mode === 'entry') {
    console.log(`${tag} entry: ${await entryX(x, st)}`);
    return;
  }
}

// ---------- menu ----------
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, res));

async function main() {
  const wallets = loadWallets();
  const xs = loadXAccounts();
  if (xs.length < 31) console.log(`PERINGATAN: akun.txt cuma ${xs.length} akun X (butuh 31)`);
  if (wallets.length < 31) console.log(`PERINGATAN: wallet.txt cuma ${wallets.length} wallet (butuh 31)`);
  const state = loadState();

  console.log('Pilih akun:');
  console.log('1. Satu akun');
  console.log('2. Semua akun (1-31)');
  console.log('3. Dari akun X sampai akhir');
  const pick = (await ask('Pilihan: ')).trim();
  let range = [];
  if (pick === '1') {
    const n = parseInt(await ask('Nomor akun (1-31): '), 10);
    range = [n];
  } else if (pick === '3') {
    const from = parseInt(await ask('Dari akun nomor: '), 10);
    for (let i = Math.max(1, from); i <= 31; i++) range.push(i);
  } else {
    for (let i = 1; i <= 31; i++) range.push(i);
  }

  console.log('');
  console.log('Pilih mode:');
  console.log('1. Setup (login + connect X)');
  console.log('2. Claim + trade');
  console.log('3. Entry X (like + repost + reply)');
  console.log('4. Semua (setup + claim + trade + entry)');
  console.log('5. Cek (login test, tanpa ubah apa-apa)');
  const m = (await ask('Mode: ')).trim();
  const mode = { '1': 'setup', '2': 'claimtrade', '3': 'entry', '4': 'semua', '5': 'cek' }[m] || 'cek';

  for (const n of range) {
    const w = wallets.find((a) => a.n === n);
    const x = xs[n - 1]; // wallet n <-> akun X n (index 0-based n-1)
    if (!w || !x) { console.log(`[${n}] wallet/akun X tidak ketemu, skip`); continue; }
    try {
      await runAccount(n, w, x, mode, state);
    } catch (e) {
      console.log(`[${n}] GAGAL: ${errText(e)}`);
    }
    saveState(state);
    await sleep(4000);
  }
  console.log('Selesai.');
  rl.close();
}

main().catch((e) => { console.error('ERROR:', e?.message ?? e); process.exit(1); });
