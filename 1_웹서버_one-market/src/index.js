// ONE마켓 연동 서버 (Cloudflare Workers + D1)
// - 화면(public/)은 같은 주소에서 함께 서비스됨
// - /api/* 만 이 코드가 처리
//
// 개발자 연결 지점: POST /api/notify  (헤더 X-Notify-Key: NOTIFY_KEY 비밀값)
//   body: { "profile_no": "1번", "from": "루이", "msg": "아직 판매하시나요?" }
//   → 그 프로필 담당 직원(+ 전체 알림 켠 대표)에게 ntfy 알림

const SESSION_DAYS = 30;
const now = () => Date.now();

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await route(req, env, ctx, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: '서버 오류' }, 500);
    }
  },

  async scheduled(_ev, env, ctx) {
    ctx.waitUntil(Promise.all([remindAll(env), runScheduledPosts(env)]));
  },
};

async function runScheduledPosts(env) {
  const due = (await env.DB.prepare(
    `SELECT sp.*, p.no AS profile_no, p.token AS token, p.proxy AS proxy
     FROM scheduled_posts sp JOIN profiles p ON p.id = sp.profile_id
     WHERE sp.status = 'pending' AND sp.run_at <= ? ORDER BY sp.run_at LIMIT 20`
  ).bind(now()).all()).results;
  for (const sp of due) {
    let ok = false, note = '';
    if (env.ACTION_HOOK) {
      try {
        const r = await fetch(env.ACTION_HOOK, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-notify-key': String(env.NOTIFY_KEY || '').replace(/^\uFEFF/, '').trim() },
          body: JSON.stringify({ profile_id: sp.profile_id, profile_no: sp.profile_no, token: sp.token, proxy: sp.proxy, action: 'post', params: parseData(sp.payload) }),
        });
        ok = r.ok; note = r.ok ? '올림' : '엔진 응답 ' + r.status;
      } catch { note = '엔진 연결 실패'; }
    } else { note = '개발자 엔진 미연결 — 대기'; }
    if (env.ACTION_HOOK) await env.DB.prepare('UPDATE scheduled_posts SET status = ?, note = ? WHERE id = ?')
      .bind(ok ? 'done' : 'failed', note, sp.id).run();
  }
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });

async function body(req) {
  try { return await req.json(); } catch { return {}; }
}

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function hashPw(pw, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return hex(bits);
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function checkPw(pw) {
  if (typeof pw !== 'string' || pw.length < 6) fail(400, '비밀번호는 6자 이상으로 정해 주세요.');
}
function checkUsername(u) {
  if (typeof u !== 'string' || !/^[a-zA-Z0-9_가-힣]{2,20}$/.test(u)) fail(400, '아이디는 2~20자 한글·영문·숫자로 정해 주세요.');
}

function getCookie(req, name) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
const sessionCookie = (token, maxAge) =>
  `om_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function newSession(env, userId) {
  const token = randHex(32);
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)')
    .bind(token, userId, now() + SESSION_DAYS * 864e5).run();
  return token;
}

async function currentUser(req, env) {
  const token = getCookie(req, 'om_session');
  if (!token) return null;
  return env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?`
  ).bind(token, now()).first();
}
async function needUser(req, env) {
  const u = await currentUser(req, env);
  if (!u) fail(401, '로그인이 필요해요.');
  return u;
}
async function needAdmin(req, env) {
  const u = await needUser(req, env);
  if (u.role !== 'admin') fail(403, '대표만 할 수 있어요.');
  return u;
}
function engineKey(req, env) {
  const key = (req.headers.get('x-notify-key') || '').trim();
  const nk = String(env.NOTIFY_KEY || '').replace(/^\uFEFF/, '').trim();
  return !!nk && safeEq(key, nk);
}
const publicUser = (u) => ({
  id: u.id, username: u.username, name: u.name, role: u.role,
  push_on: !!u.ntfy_on, push_all: !!u.ntfy_all, push_remind: u.ntfy_remind,
  memo: u.memo || '',
});

async function getProfile(env, user, id) {
  const p = await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(id).first();
  if (!p) fail(404, '프로필이 없어요.');
  if (user.role !== 'admin' && p.staff_id !== user.id) fail(403, '내 담당 프로필이 아니에요.');
  return p;
}
function parseData(s) { try { const o = JSON.parse(s || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }
const publicProfile = (p, withToken) => ({
  id: p.id, no: p.no, name: p.name, staff_id: p.staff_id, staff_name: p.staff_name ?? null,
  state: p.state, proxy: p.proxy, proxy_group_id: p.proxy_group_id, proxy_url: p.proxy_url ?? null,
  auto_bump: !!p.auto_bump, auto_verify: !!p.auto_verify,
  linked: !!p.token, unread: p.unread ?? 0,
  data: parseData(p.data),
  ...(withToken ? { token: p.token } : {}),
});
const DATA_KEYS = ['temp', 'loc', 'region', 'listings', 'hoods', 'feed', 'community'];

// ---------- 웹푸시 ----------
const VAPID_PUBLIC_DEFAULT = 'BMkjaUtkkkODOhiC0wKKbQ2EpaxRAJLsDNm_4VykSlq1OSm9Y7FcqigIuEJUKGiSkDddEmE7XnixSK5ZW-gtUxs';
const VAPID_PRIVATE_JWK_DEFAULT = { kty: 'EC', crv: 'P-256', x: 'ySNpS2SSQ4M6GILTAoptDYSlrFEAkuwM2b_hXKRKWrU', y: 'OSm9Y7FcqigIuEJUKGiSkDddEmE7XnixSK5ZW-gtUxs', d: 'lSe2PQepYNQ28cqF_TwAApz9wf0mfV1_bonLjiWOM6Y' };
const vapidPublic = (env) => env.VAPID_PUBLIC || VAPID_PUBLIC_DEFAULT;
const vapidPrivJwk = (env) => { try { return env.VAPID_PRIVATE_JWK ? JSON.parse(env.VAPID_PRIVATE_JWK) : VAPID_PRIVATE_JWK_DEFAULT; } catch { return VAPID_PRIVATE_JWK_DEFAULT; } };
const vapidSubject = (env) => env.VAPID_SUBJECT || 'mailto:push@one-market.app';

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ub64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
async function encryptPayload(text, p256dhB64, authB64) {
  const uaPub = ub64(p256dhB64), auth = ub64(authB64);
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, kp.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = cat(enc.encode(text), new Uint8Array([2]));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
async function sendOnePush(env, sub, payloadObj, signKey) {
  const aud = new URL(sub.endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claim = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: vapidSubject(env) })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signKey, enc.encode(`${head}.${claim}`));
  const jwt = `${head}.${claim}.${b64u(sig)}`;
  const headers = { Authorization: `vapid t=${jwt}, k=${vapidPublic(env)}`, TTL: '86400', Urgency: 'high' };
  let body = null;
  if (sub.p256dh && sub.auth) {
    body = await encryptPayload(JSON.stringify(payloadObj), sub.p256dh, sub.auth);
    headers['Content-Encoding'] = 'aes128gcm';
    headers['Content-Type'] = 'application/octet-stream';
  }
  const r = await fetch(sub.endpoint, { method: 'POST', headers, body });
  return r.status;
}
async function pushToUsers(env, userIds, title, bodyText, url) {
  if (!userIds.length) return { ok: false, why: '받을 사람 없음' };
  const place = userIds.map(() => '?').join(',');
  const subs = (await env.DB.prepare(`SELECT * FROM push_subs WHERE user_id IN (${place})`).bind(...userIds).all()).results;
  if (!subs.length) return { ok: false, why: '등록된 기기 없음' };
  let signKey; try { signKey = await crypto.subtle.importKey('jwk', vapidPrivJwk(env), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']); } catch { return { ok: false, why: '키 오류' }; }
  const payload = { title: String(title || '').slice(0, 80), body: String(bodyText || '').slice(0, 200), url: url || '/', at: now() };
  const dead = []; let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try { const st = await sendOnePush(env, s, payload, signKey); if (st === 404 || st === 410) dead.push(s.id); else if (st >= 200 && st < 300) sent++; } catch {}
  }));
  if (dead.length) await env.DB.prepare(`DELETE FROM push_subs WHERE id IN (${dead.map(() => '?').join(',')})`).bind(...dead).run();
  return { ok: sent > 0, sent };
}

async function remindAll(env) {
  const users = (await env.DB.prepare(
    `SELECT u.* FROM users u WHERE u.ntfy_on = 1 AND u.ntfy_remind > 0 AND EXISTS (SELECT 1 FROM push_subs s WHERE s.user_id = u.id)`
  ).all()).results;
  for (const u of users) {
    if (now() - u.last_remind_at < u.ntfy_remind * 60000) continue;
    const seeAll = u.role === 'admin' && u.ntfy_all;
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notis n JOIN profiles p ON p.id = n.profile_id
       WHERE n.kind = 'chat' AND n.replied = 0 AND n.me = 0 AND (? = 1 OR p.staff_id = ?)`
    ).bind(seeAll ? 1 : 0, u.id).first();
    if (!row.n) continue;
    await pushToUsers(env, [u.id], '답장 대기', `아직 답장 안 한 채팅 ${row.n}개`, env.SITE_URL || '/');
    await env.DB.prepare('UPDATE users SET last_remind_at = ? WHERE id = ?').bind(now(), u.id).run();
  }
}

// ---------- 라우터 ----------
async function route(req, env, ctx, url) {
  const m = req.method;
  const p = url.pathname;
  let mm;

  if (p === '/api/setup-status' && m === 'GET') {
    const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    return json({ needsSetup: r.n === 0 });
  }
  if (p === '/api/setup' && m === 'POST') {
    const b = await body(req);
    checkUsername(b.username); checkPw(b.password);
    const salt = randHex(16);
    const hash = await hashPw(b.password, salt);
    const r = await env.DB.prepare(
      `INSERT INTO users (username, name, role, pw_hash, pw_salt, created_at)
       SELECT ?, ?, 'admin', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)`
    ).bind(b.username, b.name || '대표', hash, salt, now()).run();
    if (!r.meta.changes) fail(409, '이미 대표 아이디가 있어요.');
    const token = await newSession(env, r.meta.last_row_id);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }

  if (p === '/api/login' && m === 'POST') {
    const b = await body(req);
    const u = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(b.username || '').first();
    const bad = () => fail(401, '아이디 또는 비밀번호가 맞지 않아요.');
    if (!u) { await hashPw(String(b.password || ''), '00'.repeat(16)); bad(); }
    if (!safeEq(await hashPw(String(b.password || ''), u.pw_salt), u.pw_hash)) bad();
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()).run();
    const token = await newSession(env, u.id);
    return json({ ok: true, user: publicUser(u) }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }
  if (p === '/api/logout' && m === 'POST') {
    const token = getCookie(req, 'om_session');
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  }
  if (p === '/api/me' && m === 'GET') {
    const u = await currentUser(req, env);
    return json({ user: u ? publicUser(u) : null });
  }
  if (p === '/api/me/password' && m === 'POST') {
    const u = await needUser(req, env);
    if (u.role !== 'admin') fail(403, '비밀번호는 대표만 바꿀 수 있어요.');
    const b = await body(req);
    if (!safeEq(await hashPw(String(b.current || ''), u.pw_salt), u.pw_hash)) fail(400, '지금 비밀번호가 맞지 않아요.');
    checkPw(b.password);
    const salt = randHex(16);
    await env.DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?').bind(await hashPw(b.password, salt), salt, u.id).run();
    return json({ ok: true });
  }

  if (p === '/api/push/key' && m === 'GET') { await needUser(req, env); return json({ key: vapidPublic(env) }); }
  if (p === '/api/push/subscribe' && m === 'POST') {
    const u = await needUser(req, env);
    const b = await body(req);
    const s = b.subscription || {};
    if (!s.endpoint) fail(400, '구독 정보가 없어요.');
    const p256dh = s.keys?.p256dh || '', auth = s.keys?.auth || '';
    await env.DB.prepare('INSERT INTO push_subs (user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth')
      .bind(u.id, s.endpoint, p256dh, auth, now()).run();
    if (!u.ntfy_on) await env.DB.prepare('UPDATE users SET ntfy_on = 1 WHERE id = ?').bind(u.id).run();
    return json({ ok: true });
  }
  if (p === '/api/push/unsubscribe' && m === 'POST') {
    const u = await needUser(req, env);
    const b = await body(req);
    if (b.endpoint) await env.DB.prepare('DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?').bind(u.id, b.endpoint).run();
    else await env.DB.prepare('DELETE FROM push_subs WHERE user_id = ?').bind(u.id).run();
    return json({ ok: true });
  }
  if (p === '/api/me/push' && m === 'PUT') {
    const u = await needUser(req, env);
    const b = await body(req);
    const remind = Math.max(0, Math.min(1440, parseInt(b.remind, 10) || 0));
    await env.DB.prepare('UPDATE users SET ntfy_on = ?, ntfy_all = ?, ntfy_remind = ? WHERE id = ?')
      .bind(b.on ? 1 : 0, u.role === 'admin' && b.all ? 1 : 0, remind, u.id).run();
    return json({ ok: true });
  }
  if (p === '/api/me/push/test' && m === 'POST') {
    const u = await needUser(req, env);
    const r = await pushToUsers(env, [u.id], 'ONE마켓 테스트', `${u.name || u.username}님, 폰 알림이 잘 와요!`, env.SITE_URL || '/');
    if (!r.ok) fail(400, '이 기기에 알림이 아직 등록 안 됐어요. (' + (r.why || '') + ')');
    return json({ ok: true });
  }

  if (p === '/api/staff' && m === 'GET') {
    await needAdmin(req, env);
    const rows = (await env.DB.prepare(
      `SELECT u.id, u.username, u.name, u.role, u.ntfy_on, u.created_at,
              (SELECT COUNT(*) FROM profiles p WHERE p.staff_id = u.id) AS profile_count,
              (SELECT COUNT(*) FROM push_subs s WHERE s.user_id = u.id) AS sub_count
       FROM users u ORDER BY u.role = 'admin' DESC, u.id`
    ).all()).results;
    return json({ staff: rows.map((r) => ({ ...r, push_on: !!r.ntfy_on, push_set: r.sub_count > 0, ntfy_on: undefined, sub_count: undefined })) });
  }
  if (p === '/api/staff' && m === 'POST') {
    await needAdmin(req, env);
    const b = await body(req);
    checkUsername(b.username); checkPw(b.password);
    const exists = await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(b.username).first();
    if (exists) fail(409, '이미 있는 아이디예요.');
    const salt = randHex(16);
    const r = await env.DB.prepare(
      `INSERT INTO users (username, name, role, pw_hash, pw_salt, created_at) VALUES (?,?, 'staff', ?,?,?)`
    ).bind(b.username, String(b.name || '').slice(0, 30), await hashPw(b.password, salt), salt, now()).run();
    return json({ ok: true, id: r.meta.last_row_id });
  }
  if ((mm = p.match(/^\/api\/staff\/(\d+)$/))) {
    const admin = await needAdmin(req, env);
    const id = +mm[1];
    const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (!target) fail(404, '없는 아이디예요.');
    if (m === 'PATCH') {
      const b = await body(req);
      if (b.name !== undefined) await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(String(b.name).slice(0, 30), id).run();
      if (b.password) {
        checkPw(b.password);
        const salt = randHex(16);
        await env.DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?').bind(await hashPw(b.password, salt), salt, id).run();
        await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
      }
      return json({ ok: true });
    }
    if (m === 'DELETE') {
      if (target.role === 'admin' || id === admin.id) fail(400, '대표 아이디는 지울 수 없어요.');
      await env.DB.batch([
        env.DB.prepare('UPDATE profiles SET staff_id = NULL WHERE staff_id = ?').bind(id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
      ]);
      return json({ ok: true });
    }
  }

  // ✅ 수정됨: 프로필 목록 조회 시 프록시 그룹 정보 포함
  if (p === '/api/profiles' && m === 'GET') {
    const eng = engineKey(req, env);
    const u = eng ? { role: 'admin', id: 0 } : await needUser(req, env);
    const sql = `SELECT p.*, s.name AS staff_name, pg.proxy_url AS proxy_url,
                   (SELECT COUNT(*) FROM notis n WHERE n.profile_id = p.id AND n.replied = 0 AND n.me = 0) AS unread
                 FROM profiles p 
                 LEFT JOIN users s ON s.id = p.staff_id 
                 LEFT JOIN proxy_groups pg ON pg.id = p.proxy_group_id
                 ${u.role === 'admin' ? '' : 'WHERE p.staff_id = ?'}
                 ORDER BY p.id`;
    const st = env.DB.prepare(sql);
    const rows = (await (u.role === 'admin' ? st : st.bind(u.id)).all()).results;
    return json({ profiles: rows.map((r) => publicProfile(r, eng)) });
  }
  
  // ✅ 수정됨: 프로필 생성 시 자동 프록시 그룹 할당 (1 IP당 3계정)
  if (p === '/api/profiles' && m === 'POST') {
    await needAdmin(req, env);
    const b = await body(req);
    
    // 1 IP당 3개 계정 제한: 계정이 3개 미만인 프록시 그룹 찾기
    let group = await env.DB.prepare(`
      SELECT pg.id, COUNT(p.id) as count 
      FROM proxy_groups pg 
      LEFT JOIN profiles p ON p.proxy_group_id = pg.id 
      GROUP BY pg.id 
      HAVING count < 3 
      ORDER BY count ASC 
      LIMIT 1
    `).first();

    let proxy_group_id = null;
    if (group) {
      proxy_group_id = group.id;
    } else {
      // 3개 미만인 그룹이 없으면 새 그룹 생성
      const newGroup = await env.DB.prepare(`
        INSERT INTO proxy_groups (name, proxy_url, created_at) 
        VALUES (?, '', ?)
      `).bind(`Group-${Date.now()}`, now()).run();
      proxy_group_id = newGroup.meta.last_row_id;
    }

    const last = await env.DB.prepare('SELECT COUNT(*) AS n FROM profiles').first();
    const no = String(b.no || `${last.n + 1}번`).slice(0, 20);
    
    const r = await env.DB.prepare(`
      INSERT INTO profiles (no, staff_id, proxy_group_id, created_at) 
      VALUES (?, ?, ?, ?)
    `).bind(no, b.staff_id || null, proxy_group_id, now()).run();
    
    return json({ ok: true, id: r.meta.last_row_id, proxy_group_id });
  }
  
  if ((mm = p.match(/^\/api\/profiles\/(\d+)$/))) {
    const eng = engineKey(req, env);
    const u = eng ? { role: 'admin', id: 0 } : await needUser(req, env);
    const prof = await getProfile(env, u, +mm[1]);
    if (m === 'GET') {
      // ✅ 프록시 그룹 URL도 함께 반환
      const pg = await env.DB.prepare('SELECT proxy_url FROM proxy_groups WHERE id = ?').bind(prof.proxy_group_id).first();
      return json({ profile: { ...publicProfile(prof, true), proxy_url: pg?.proxy_url || null } });
    }
    if (m === 'PATCH') {
      const b = await body(req);
      const sets = [], vals = [];
      const put = (col, v) => { sets.push(col + ' = ?'); vals.push(v); };
      if (b.token !== undefined) put('token', String(b.token).slice(0, 20000));
      if (b.state !== undefined && ['in', 'out', 'sus'].includes(b.state)) put('state', b.state);
      if (b.name !== undefined) put('name', String(b.name).slice(0, 40));
      if (b.proxy !== undefined) put('proxy', String(b.proxy).slice(0, 200));
      if (b.proxy_group_id !== undefined) put('proxy_group_id', b.proxy_group_id);
      if (b.auto_bump !== undefined) put('auto_bump', b.auto_bump ? 1 : 0);
      if (b.auto_verify !== undefined) put('auto_verify', b.auto_verify ? 1 : 0);
      if (b.data && typeof b.data === 'object') {
        const merged = parseData(prof.data);
        for (const k of DATA_KEYS) if (k in b.data) merged[k] = b.data[k];
        const s = JSON.stringify(merged);
        if (s.length > 500000) fail(400, '프로필 정보가 너무 커요.');
        put('data', s);
      }
      if (u.role === 'admin') {
        if (b.no !== undefined) put('no', String(b.no).slice(0, 20));
        if (b.staff_id !== undefined) put('staff_id', b.staff_id || null);
      }
      if (sets.length) await env.DB.prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, prof.id).run();
      return json({ ok: true });
    }
    if (m === 'DELETE') {
      if (eng) fail(403, '엔진은 삭제할 수 없어요.');
      if (u.role !== 'admin') fail(403, '대표만 지울 수 있어요.');
      await env.DB.prepare('DELETE FROM profiles WHERE id = ?').bind(prof.id).run();
      return json({ ok: true });
    }
  }

  if ((mm = p.match(/^\/api\/profiles\/(\d+)\/action$/)) && m === 'POST') {
    const u = await needUser(req, env);
    const prof = await getProfile(env, u, +mm[1]);
    const b = await body(req);
    const ALLOWED = ['post', 'editListing', 'bump', 'markSold', 'deleteListing', 'deleteListings', 'communityPost', 'verifyHood', 'changeHood', 'refresh'];
    if (!ALLOWED.includes(b.action)) fail(400, '알 수 없는 동작이에요.');
    if (!prof.token && b.action !== 'refresh') fail(400, '먼저 이 프로필을 연동해 주세요.');
    let forwarded = false, result = null, why = '';
    if (env.ACTION_HOOK) {
      try {
        const r = await fetch(env.ACTION_HOOK, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-notify-key': String(env.NOTIFY_KEY || '').replace(/^\uFEFF/, '').trim() },
          body: JSON.stringify({ profile_id: prof.id, profile_no: prof.no, token: prof.token, proxy: prof.proxy, action: b.action, params: b.params || {} }),
        });
        forwarded = r.ok;
        try { result = await r.json(); } catch {}
        if (!r.ok) why = '엔진 응답 ' + r.status;
      } catch { why = '엔진에 연결 못 함'; }
    } else {
      why = '개발자 엔진(ACTION_HOOK)이 아직 연결 안 됨';
    }
    return json({ ok: true, forwarded, result, why });
  }

  if (p === '/api/scheduled' && m === 'GET') {
    const u = await needUser(req, env);
    const rows = (await env.DB.prepare(
      `SELECT sp.id, sp.profile_id, sp.run_at, sp.payload, sp.status, sp.note, sp.created_at, p.no AS profile_no
       FROM scheduled_posts sp JOIN profiles p ON p.id = sp.profile_id
       WHERE sp.status IN ('pending','failed') ${u.role === 'admin' ? '' : 'AND p.staff_id = ?1'}
       ORDER BY sp.status = 'failed' DESC, sp.run_at LIMIT 200`
    ).bind(...(u.role === 'admin' ? [] : [u.id])).all()).results;
    return json({ scheduled: rows.map((r) => ({ ...r, payload: parseData(r.payload) })) });
  }
  if (p === '/api/scheduled' && m === 'POST') {
    const u = await needUser(req, env);
    const b = await body(req);
    const runAt = b.run_at ? Number(b.run_at) : 0;
    const items = Array.isArray(b.items) && b.items.length
      ? b.items.map((it) => ({ id: +it.profile_id, params: it.params || {} }))
      : (Array.isArray(b.profile_ids) ? b.profile_ids : [b.profile_id]).map((id) => ({ id: +id, params: b.params || {} }));
    let n = 0, immediate = 0;
    for (const it of items) {
      const prof = await getProfile(env, u, it.id);
      const payload = JSON.stringify(it.params);
      if (payload.length > 500000) fail(400, '글이 너무 커요.');
      if (runAt && runAt > now()) {
        await env.DB.prepare('INSERT INTO scheduled_posts (profile_id, creator_id, run_at, payload, created_at) VALUES (?,?,?,?,?)')
          .bind(prof.id, u.id, runAt, payload, now()).run();
        n++;
      } else if (!env.ACTION_HOOK) {
        await env.DB.prepare('INSERT INTO scheduled_posts (profile_id, creator_id, run_at, payload, note, created_at) VALUES (?,?,?,?,?,?)').bind(prof.id, u.id, now(), payload, '엔진 미연결 — 대기', now()).run(); n++;
      } else {
        try { await fetch(env.ACTION_HOOK, { method: 'POST', headers: { 'content-type': 'application/json', 'x-notify-key': String(env.NOTIFY_KEY || '').replace(/^\uFEFF/, '').trim() }, body: JSON.stringify({ profile_id: prof.id, profile_no: prof.no, token: prof.token, proxy: prof.proxy, action: 'post', params: it.params }) }); immediate++; } catch {}
      }
    }
    return json({ ok: true, scheduled: n, posted: immediate, hook: !!env.ACTION_HOOK });
  }
  if ((mm = p.match(/^\/api\/scheduled\/(\d+)$/)) && m === 'DELETE') {
    const u = await needUser(req, env);
    const sp = await env.DB.prepare('SELECT sp.*, p.staff_id FROM scheduled_posts sp JOIN profiles p ON p.id = sp.profile_id WHERE sp.id = ?').bind(+mm[1]).first();
    if (!sp) fail(404, '없는 예약이에요.');
    if (u.role !== 'admin' && sp.staff_id !== u.id) fail(403, '내 예약이 아니에요.');
    await env.DB.prepare(`UPDATE scheduled_posts SET status = 'canceled' WHERE id = ?`).bind(sp.id).run();
    return json({ ok: true });
  }

  if (p === '/api/alert' && m === 'POST') {
    const key = req.headers.get('x-notify-key') || '';
    const nk = String(env.NOTIFY_KEY || '').replace(/^\uFEFF/, '').trim();
    if (!nk || !safeEq(key.trim(), nk)) fail(401, 'NOTIFY_KEY가 맞지 않아요.');
    const b = await body(req);
    const prof = b.profile_id
      ? await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(b.profile_id).first()
      : await env.DB.prepare('SELECT * FROM profiles WHERE no = ?').bind(String(b.profile_no || '')).first();
    if (!prof) fail(404, '그 프로필이 없어요.');
    const type = String(b.type || '알림').slice(0, 40), msg = String(b.msg || '').slice(0, 500);
    await env.DB.prepare('INSERT INTO notis (profile_id, kind, alert_type, from_name, msg, created_at) VALUES (?, \'alert\', ?, ?, ?, ?)')
      .bind(prof.id, type, type, msg, now()).run();
    if (type.includes('정지')) await env.DB.prepare(`UPDATE profiles SET state = 'sus' WHERE id = ?`).bind(prof.id).run();
    else if (type.includes('로그아웃')) await env.DB.prepare(`UPDATE profiles SET state = 'out' WHERE id = ?`).bind(prof.id).run();
    const targets = (await env.DB.prepare(`SELECT id FROM users WHERE ntfy_on = 1 AND (id = ? OR (role = 'admin' AND ntfy_all = 1))`).bind(prof.staff_id ?? -1).all()).results;
    ctx.waitUntil(pushToUsers(env, targets.map((t) => t.id), `[${prof.no}] ${type}`, msg, env.SITE_URL || '/'));
    return json({ ok: true });
  }
  if (p === '/api/alerts' && m === 'GET') {
    const u = await needUser(req, env);
    const rows = (await env.DB.prepare(
      `SELECT n.id, n.alert_type, n.msg, n.checked, n.created_at, n.profile_id, p.no AS profile_no, p.name AS profile_name
       FROM notis n JOIN profiles p ON p.id = n.profile_id
       WHERE n.kind = 'alert' ${u.role === 'admin' ? '' : 'AND p.staff_id = ?1'}
       ORDER BY n.id DESC LIMIT 300`
    ).bind(...(u.role === 'admin' ? [] : [u.id])).all()).results;
    return json({ alerts: rows });
  }
  if ((mm = p.match(/^\/api\/alerts\/(\d+)\/check$/)) && m === 'POST') {
    const u = await needUser(req, env);
    const a = await env.DB.prepare('SELECT n.*, p.staff_id FROM notis n JOIN profiles p ON p.id = n.profile_id WHERE n.id = ? AND n.kind = \'alert\'').bind(+mm[1]).first();
    if (!a) fail(404, '없는 알림이에요.');
    if (u.role !== 'admin' && a.staff_id !== u.id) fail(403, '내 알림이 아니에요.');
    await env.DB.prepare('UPDATE notis SET checked = 1 WHERE id = ?').bind(a.id).run();
    return json({ ok: true });
  }
  if (p === '/api/alerts/check-all' && m === 'POST') {
    const u = await needUser(req, env);
    if (u.role === 'admin') await env.DB.prepare(`UPDATE notis SET checked = 1 WHERE kind = 'alert'`).run();
    else await env.DB.prepare(`UPDATE notis SET checked = 1 WHERE kind = 'alert' AND profile_id IN (SELECT id FROM profiles WHERE staff_id = ?)`).bind(u.id).run();
    return json({ ok: true });
  }

  if (p === '/api/me/memo' && m === 'PUT') {
    const u = await needUser(req, env);
    const b = await body(req);
    await env.DB.prepare('UPDATE users SET memo = ? WHERE id = ?').bind(String(b.memo || '').slice(0, 20000), u.id).run();
    return json({ ok: true });
  }

  if (p === '/api/settings/ai') {
    const u = await needUser(req, env);
    if (m === 'GET') {
      const r = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'ai_key'`).first();
      return json({ connected: !!(r && r.value), hint: r && r.value ? r.value.slice(0, 7) + '…' : '' });
    }
    if (m === 'PUT') {
      if (u.role !== 'admin') fail(403, '대표만 바꿀 수 있어요.');
      const b = await body(req);
      const key = String(b.key || '').trim();
      if (key) await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('ai_key', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(key).run();
      else await env.DB.prepare(`DELETE FROM settings WHERE key = 'ai_key'`).run();
      return json({ ok: true });
    }
  }

  if (p === '/api/chats' && m === 'GET') {
    const u = await needUser(req, env);
    const rows = (await env.DB.prepare(
      `SELECT n.profile_id, p.no AS profile_no, n.from_name,
              MAX(n.id) AS last_id, MAX(n.created_at) AS last_at,
              SUM(CASE WHEN n.me = 0 AND n.replied = 0 THEN 1 ELSE 0 END) AS unread
       FROM notis n JOIN profiles p ON p.id = n.profile_id
       WHERE n.kind = 'chat' ${u.role === 'admin' ? '' : 'AND p.staff_id = ?1'}
       GROUP BY n.profile_id, n.from_name ORDER BY last_id DESC LIMIT 300`
    ).bind(...(u.role === 'admin' ? [] : [u.id])).all()).results;
    if (rows.length) {
      const ids = rows.map((r) => r.last_id);
      const last = (await env.DB.prepare(`SELECT id, msg, me FROM notis WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results;
      const byId = Object.fromEntries(last.map((x) => [x.id, x]));
      rows.forEach((r) => { r.msg = byId[r.last_id]?.msg || ''; r.last_me = !!byId[r.last_id]?.me; });
    }
    return json({ chats: rows });
  }
  if (p === '/api/chats/messages' && m === 'GET') {
    const u = await needUser(req, env);
    const prof = await getProfile(env, u, +url.searchParams.get('profile_id'));
    const from = url.searchParams.get('from') || '';
    const rows = (await env.DB.prepare(
      `SELECT id, msg, me, created_at FROM notis WHERE kind = 'chat' AND profile_id = ? AND from_name = ? ORDER BY id DESC LIMIT 200`
    ).bind(prof.id, from).all()).results.reverse();
    return json({ messages: rows });
  }
  if (p === '/api/chats/read' && m === 'POST') {
    const u = await needUser(req, env);
    const b = await body(req);
    const prof = await getProfile(env, u, +b.profile_id);
    await env.DB.prepare('UPDATE notis SET replied = 1 WHERE profile_id = ? AND from_name = ?').bind(prof.id, String(b.from || '')).run();
    return json({ ok: true });
  }
  if (p === '/api/chats/send' && m === 'POST') {
    const u = await needUser(req, env);
    const b = await body(req);
    const prof = await getProfile(env, u, +b.profile_id);
    const to = String(b.to || '').slice(0, 40), text = String(b.text || '').trim().slice(0, 1000);
    const photo = typeof b.photo === 'string' ? b.photo : '';
    const isPhoto = !!photo;
    if (!text && !isPhoto) fail(400, '보낼 내용이 없어요.');
    const shown = isPhoto ? (text ? '📷 사진 · ' + text : '📷 사진') : text;
    await env.DB.batch([
      env.DB.prepare('INSERT INTO notis (profile_id, from_name, msg, me, replied, created_at) VALUES (?,?,?,1,1,?)').bind(prof.id, to, shown, now()),
      env.DB.prepare('UPDATE notis SET replied = 1 WHERE profile_id = ? AND from_name = ?').bind(prof.id, to),
    ]);
    let delivered = false;
    if (env.SEND_HOOK) {
      try {
        const payload = { profile_id: prof.id, profile_no: prof.no, to, text };
        if (isPhoto) { payload.type = 'photo'; payload.photo = photo; payload.w = b.w || 0; payload.h = b.h || 0; }
        const r = await fetch(env.SEND_HOOK, { method: 'POST', headers: { 'content-type': 'application/json', 'x-notify-key': String(env.NOTIFY_KEY || '').replace(/^\uFEFF/, '').trim() },
          body: JSON.stringify(payload) });
        delivered = r.ok;
      } catch {}
    }
    return json({ ok: true, delivered, photo: isPhoto });
  }

  if (p === '/api/notis' && m === 'GET') {
    const u = await needUser(req, env);
    const rows = (await env.DB.prepare(
      `SELECT n.*, p.no AS profile_no FROM notis n JOIN profiles p ON p.id = n.profile_id
       WHERE n.me = 0 ${u.role === 'admin' ? '' : 'AND p.staff_id = ?1'}
       ORDER BY n.id DESC LIMIT 200`
    ).bind(...(u.role === 'admin' ? [] : [u.id])).all()).results;
    return json({ notis: rows });
  }
  if ((mm = p.match(/^\/api\/profiles\/(\d+)\/replied$/)) && m === 'POST') {
    const u = await needUser(req, env);
    const prof = await getProfile(env, u, +mm[1]);
    await env.DB.prepare('UPDATE notis SET replied = 1 WHERE profile_id = ?').bind(prof.id).run();
    return json({ ok: true });
  }

  if (p === '/api/notify' && m === 'POST') {
    const key = req.headers.get('x-notify-key') || '';
    const nk = String(env.NOTIFY_KEY || '').replace(/^\uFEFF/, '').trim();
    if (!nk || !safeEq(key.trim(), nk)) fail(401, 'NOTIFY_KEY가 맞지 않아요.');
    const b = await body(req);
    const prof = b.profile_id
      ? await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(b.profile_id).first()
      : await env.DB.prepare('SELECT * FROM profiles WHERE no = ?').bind(String(b.profile_no || '')).first();
    if (!prof) fail(404, '그 프로필이 없어요.');
    const from = String(b.from || '').slice(0, 40), msg = String(b.msg || '').slice(0, 500);
    await env.DB.prepare('INSERT INTO notis (profile_id, from_name, msg, created_at) VALUES (?,?,?,?)')
      .bind(prof.id, from, msg, now()).run();
    const targets = (await env.DB.prepare(
      `SELECT id FROM users WHERE ntfy_on = 1 AND (id = ? OR (role = 'admin' AND ntfy_all = 1))`
    ).bind(prof.staff_id ?? -1).all()).results;
    ctx.waitUntil(pushToUsers(env, targets.map((t) => t.id), `당근 새 채팅 [${prof.no}]`, `${from}: ${msg}`, env.SITE_URL || '/'));
    return json({ ok: true, sent_to: targets.length });
  }

  // ✅ 추가: 프록시 그룹 관리 API (대표 전용)
  if (p === '/api/proxy-groups' && m === 'GET') {
    await needAdmin(req, env);
    const rows = (await env.DB.prepare(`
      SELECT pg.*, COUNT(p.id) as account_count
      FROM proxy_groups pg
      LEFT JOIN profiles p ON p.proxy_group_id = pg.id
      GROUP BY pg.id
      ORDER BY pg.id
    `).all()).results;
    return json({ groups: rows });
  }
  if (p === '/api/proxy-groups' && m === 'POST') {
    await needAdmin(req, env);
    const b = await body(req);
    const r = await env.DB.prepare(`
      INSERT INTO proxy_groups (name, proxy_url, created_at) 
      VALUES (?, ?, ?)
    `).bind(String(b.name || '').slice(0, 40), String(b.proxy_url || '').slice(0, 500), now()).run();
    return json({ ok: true, id: r.meta.last_row_id });
  }
  if ((mm = p.match(/^\/api\/proxy-groups\/(\d+)$/))) {
    await needAdmin(req, env);
    const id = +mm[1];
    if (m === 'PATCH') {
      const b = await body(req);
      if (b.proxy_url !== undefined) {
        await env.DB.prepare('UPDATE proxy_groups SET proxy_url = ? WHERE id = ?')
          .bind(String(b.proxy_url || '').slice(0, 500), id).run();
      }
      if (b.name !== undefined) {
        await env.DB.prepare('UPDATE proxy_groups SET name = ? WHERE id = ?')
          .bind(String(b.name || '').slice(0, 40), id).run();
      }
      return json({ ok: true });
    }
    if (m === 'DELETE') {
      const count = await env.DB.prepare('SELECT COUNT(*) as n FROM profiles WHERE proxy_group_id = ?').bind(id).first();
      if (count.n > 0) fail(400, '이 그룹에 연결된 계정이 있어요. 먼저 계정을 다른 그룹으로 옮겨 주세요.');
      await env.DB.prepare('DELETE FROM proxy_groups WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }
  }

  // ✅ 추가: 테스트용 랜덤 지연 시뮬레이션
  if (p === '/api/test-action' && m === 'POST') {
    const u = await needUser(req, env);
    const b = await body(req);
    const prof = await getProfile(env, u, +b.profile_id);
    const pg = await env.DB.prepare('SELECT * FROM proxy_groups WHERE id = ?').bind(prof.proxy_group_id).first();
    const delay = Math.floor(Math.random() * (10000 - 3000 + 1)) + 3000;
    return json({ 
      ok: true, 
      message: `${prof.no}(${prof.name || '이름없음'}) 작업 준비`,
      proxy_group_id: prof.proxy_group_id,
      proxy_url: pg?.proxy_url || '미설정',
      simulated_delay_ms: delay
    });
  }

  fail(404, '없는 주소예요.');
}
