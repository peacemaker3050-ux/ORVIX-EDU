/**
 * ORVIX EDU / UniBot — Cloudflare Worker Backend
 * Drop-in replacement for Railway api.py on Cloudflare Workers Free Tier + D1.
 */

const GROQ_TRANSCRIBE_MODEL = "whisper-large-v3-turbo";
const GROQ_CHAT_MODEL = "openai/gpt-oss-120b";
const APP_ICON_URL = "https://peacemaker3050-ux.github.io/2ndMec/icon-512.png";
const OWNER_EMAILS = ["peacemaker3050@gmail.com", "hamdy447702@feng.bu.edu.eg"];

// In-memory short-lived token/JWK caches per isolate
let _fcmTokenCache = { token: "", expiresAt: 0 };
let _rtdbTokenCache = { token: "", expiresAt: 0 };
let _driveTokenCache = { token: "", expiresAt: 0 };
let _jwkCache = { keys: [], expiresAt: 0 };

// ==========================================
// 1. CORS & JSON Helpers
// ==========================================
function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  const allowed = [
    "https://peacemaker3050-ux.github.io",
    "https://claude.ai",
    "https://localhost",
    "http://localhost",
    "capacitor://localhost",
  ];
  const allowOrigin = allowed.includes(origin) ? origin : "*";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Key, X-Admin-Email, X-Admin-Password",
    "Access-Control-Allow-Credentials": "true",
  };
}

function jsonResponse(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(request),
    },
  });
}

function normalizeScopeKey(scopeKey, env) {
  const s = String(scopeKey || env.DEFAULT_SCOPE_KEY || "ميكانيكا__second__term2").trim();
  return s || "ميكانيكا__second__term2";
}

function scopedDbBase(scopeKey, env) {
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  return `${base}/scopes/${encodeURIComponent(normalizeScopeKey(scopeKey, env))}`;
}

function unwrapFirebaseData(raw) {
  let parsed = raw;
  while (parsed && typeof parsed.data === "string") {
    try {
      parsed = JSON.parse(parsed.data);
    } catch {
      break;
    }
  }
  if (parsed && typeof parsed.data === "object" && parsed.data !== null) {
    parsed = parsed.data;
  }
  return parsed || { database: {} };
}

async function getDatabase(scopeKey, env) {
  try {
    const resp = await fetch(`${scopedDbBase(scopeKey, env)}/.json`, {
      headers: { "Cache-Control": "no-cache" },
      cf: { cacheTtl: 0 },
    });
    if (!resp.ok) return { database: {} };
    const raw = await resp.json();
    return unwrapFirebaseData(raw);
  } catch (err) {
    console.error("getDatabase error:", scopeKey, err?.message || err);
    return { database: {} };
  }
}

const WA_CANONICAL_SCOPES = [
  "اعدادي__prep__term1",
  "اعدادي__prep__term2",
  "ميكانيكا__first__term1",
  "ميكانيكا__first__term2",
  "ميكانيكا__second__term1",
  "ميكانيكا__second__term2",
  "ميكانيكا__third_production__term1",
  "ميكانيكا__third_production__term2",
  "ميكانيكا__third_power__term1",
  "ميكانيكا__third_power__term2",
  "ميكانيكا__third_mechatronics__term1",
  "ميكانيكا__third_mechatronics__term2",
  "ميكانيكا__fourth_production__term1",
  "ميكانيكا__fourth_production__term2",
  "ميكانيكا__fourth_power__term1",
  "ميكانيكا__fourth_power__term2",
  "ميكانيكا__fourth_mechatronics__term1",
  "ميكانيكا__fourth_mechatronics__term2",
  "كهرباء__first__term1",
  "كهرباء__first__term2",
  "كهرباء__second__term1",
  "كهرباء__second__term2",
  "كهرباء__third__term1",
  "كهرباء__third__term2",
  "كهرباء__fourth__term1",
  "كهرباء__fourth__term2",
  "اتصالات__first__term1",
  "اتصالات__first__term2",
  "اتصالات__second__term1",
  "اتصالات__second__term2",
  "اتصالات__third__term1",
  "اتصالات__third__term2",
  "اتصالات__fourth__term1",
  "اتصالات__fourth__term2",
  "مدني__first__term1",
  "مدني__first__term2",
  "مدني__second__term1",
  "مدني__second__term2",
  "مدني__third__term1",
  "مدني__third__term2",
  "مدني__fourth__term1",
  "مدني__fourth__term2",
  "عمارة__first__term1",
  "عمارة__first__term2",
  "عمارة__second__term1",
  "عمارة__second__term2",
  "عمارة__third__term1",
  "عمارة__third__term2",
  "عمارة__fourth__term1",
  "عمارة__fourth__term2",
];

async function getAllScopeKeys(env) {
  const merged = [...WA_CANONICAL_SCOPES];
  try {
    const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
    const resp = await fetch(`${base}/scopes.json?shallow=true`, {
      headers: { "Cache-Control": "no-cache" },
      cf: { cacheTtl: 0 },
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data && typeof data === "object") {
        for (const k of Object.keys(data)) {
          if (!merged.includes(k)) merged.push(k);
        }
      }
    }
  } catch { }
  return merged;
}

// ==========================================
// 2. Crypto / Firebase Auth & FCM v1
// ==========================================
function base64UrlToUint8Array(b64u) {
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function uint8ArrayToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem) {
  const clean = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const bin = atob(clean);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

function getServiceAccount(env) {
  if (!env.SERVICE_ACCOUNT_JSON) return null;
  try {
    return JSON.parse(env.SERVICE_ACCOUNT_JSON);
  } catch {
    return null;
  }
}

async function getFirebaseJwks() {
  const now = Date.now();
  if (_jwkCache.keys.length > 0 && now < _jwkCache.expiresAt) {
    return _jwkCache.keys;
  }
  const resp = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  if (!resp.ok) return [];
  const data = await resp.json();
  _jwkCache = { keys: data.keys || [], expiresAt: now + 3600 * 1000 };
  return _jwkCache.keys;
}

async function verifyFirebaseIdToken(idToken, env) {
  if (!idToken) return null;
  try {
    const parts = idToken.split(".");
    if (parts.length !== 3) return null;
    const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[1])));

    const sa = getServiceAccount(env);
    const projectId = sa?.project_id || "libirary-b2424";
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp < nowSec) return null;
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;

    const jwks = await getFirebaseJwks();
    const jwk = jwks.find((k) => k.kid === header.kid);
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const sigBytes = base64UrlToUint8Array(parts[2]);
    const dataBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, dataBytes);
    if (!valid) return null;

    return {
      email: String(payload.email || "").trim().toLowerCase(),
      uid: String(payload.user_id || payload.sub || "").trim(),
    };
  } catch {
    return null;
  }
}

function isOwnerEmail(email) {
  const e = String(email || "").trim().toLowerCase();
  return Boolean(e && OWNER_EMAILS.includes(e));
}

function decodeRtdbEmailKey(k) {
  return String(k || "").trim().toLowerCase().replace(/,/g, ".");
}

async function getScopePermissions(scopeKey, env) {
  try {
    const resp = await fetch(`${scopedDbBase(scopeKey, env)}/.json`);
    if (!resp.ok) return { admins: [], subjectAdmins: {} };
    const raw = await resp.json();
    const rtdb = unwrapFirebaseData(raw);
    const cfgNode = raw && typeof raw.CONFIG === "object" && raw.CONFIG !== null ? raw.CONFIG : {};

    const scopeAdmins = new Set();
    const subjectAdmins = {};
    const addSub = (email, sub) => {
      const e = String(email || "").trim().toLowerCase();
      const s = String(sub || "").trim();
      if (!e || !s) return;
      if (!subjectAdmins[e]) subjectAdmins[e] = [];
      if (!subjectAdmins[e].includes(s)) subjectAdmins[e].push(s);
    };

    const rawAdmins = [
      ...(Array.isArray(cfgNode.admins) ? cfgNode.admins : []),
      ...(Array.isArray(rtdb.admins) ? rtdb.admins : []),
    ];
    for (const a of rawAdmins) {
      if (typeof a === "string") {
        const e = a.trim().toLowerCase();
        if (e) scopeAdmins.add(e);
      } else if (a && typeof a === "object" && a.email) {
        const e = String(a.email).trim().toLowerCase();
        if (a.type === "subject" && a.subject) addSub(e, a.subject);
        else if (e) scopeAdmins.add(e);
      }
    }

    const rawSubMaps = [cfgNode.subjectAdmins, rtdb.subjectAdmins];
    for (const m of rawSubMaps) {
      if (!m || typeof m !== "object") continue;
      for (const [k, list] of Object.entries(m)) {
        const e = decodeRtdbEmailKey(k);
        if (Array.isArray(list)) {
          for (const s of list) addSub(e, s);
        }
      }
    }

    return { admins: [...scopeAdmins], subjectAdmins };
  } catch {
    return { admins: [], subjectAdmins: {} };
  }
}

async function isScopeAdmin(scopeKey, email, env) {
  if (!email) return false;
  const emailL = String(email).trim().toLowerCase();
  if (isOwnerEmail(emailL)) return true;
  const perms = await getScopePermissions(scopeKey, env);
  return perms.admins.includes(emailL);
}

async function verifyOrvixStudentIdentity(email, password, env) {
  const emailL = String(email || "").trim().toLowerCase();
  const pass = String(password || "");
  if (!emailL || !emailL.includes("@")) return false;
  try {
    const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
    const safeUser = emailL.split("@")[0].replace(/\./g, "_");
    let qAuth = "";
    try {
      const dbToken = await getRtdbAccessToken(env);
      if (dbToken) qAuth = `?access_token=${encodeURIComponent(dbToken)}`;
    } catch { }
    const resp = await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json${qAuth}`);
    const student = resp.ok ? await resp.json() : null;
    if (isOwnerEmail(emailL)) {
      if (student && typeof student === "object" && student.password && String(student.password) !== pass) {
        return false;
      }
      return true;
    }
    if (!student || typeof student !== "object") return false;
    if (String(student.email || "").trim().toLowerCase() !== emailL) return false;
    if (student.password && String(student.password) !== pass) return false;
    return true;
  } catch {
    return isOwnerEmail(emailL);
  }
}

async function getCallerPermission(request, bodyOrForm, scopeKey, env) {
  const adminApiKey = env.INTERNAL_ADMIN_KEY || "";
  const providedKey = request.headers.get("X-Admin-Key") || "";
  if (adminApiKey && providedKey === adminApiKey) {
    return { allowed: true, tier: "owner", email: "internal", subjects: null };
  }

  let verifiedEmail = "";
  const authHeader = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const token = String(bodyOrForm?.idToken || authHeader || "").trim();
  if (token) {
    const decoded = await verifyFirebaseIdToken(token, env);
    if (decoded && decoded.email) verifiedEmail = decoded.email.toLowerCase();
  }

  if (!verifiedEmail) {
    const adminEmail = String(bodyOrForm?.adminEmail || request.headers.get("X-Admin-Email") || "").trim().toLowerCase();
    const adminPassword = String(bodyOrForm?.adminPassword || request.headers.get("X-Admin-Password") || "");
    if (adminEmail && (await verifyOrvixStudentIdentity(adminEmail, adminPassword, env))) {
      verifiedEmail = adminEmail;
    }
  }

  if (!verifiedEmail) return { allowed: false };
  if (isOwnerEmail(verifiedEmail)) {
    return { allowed: true, tier: "owner", email: verifiedEmail, subjects: null };
  }

  const perms = await getScopePermissions(scopeKey, env);
  if (perms.admins.includes(verifiedEmail)) {
    return { allowed: true, tier: "scope", email: verifiedEmail, subjects: null };
  }
  const assignedSubjects = perms.subjectAdmins[verifiedEmail];
  if (Array.isArray(assignedSubjects) && assignedSubjects.length > 0) {
    return { allowed: true, tier: "subject", email: verifiedEmail, subjects: assignedSubjects };
  }
  return { allowed: false };
}

async function isAuthorizedAdmin(request, bodyOrForm, scopeKey, env) {
  const perm = await getCallerPermission(request, bodyOrForm, scopeKey, env);
  return perm.allowed;
}

async function getFcmAccessToken(env) {
  const now = Date.now();
  if (_fcmTokenCache.token && now < _fcmTokenCache.expiresAt) {
    return _fcmTokenCache.token;
  }
  const sa = getServiceAccount(env);
  if (!sa || !sa.private_key || !sa.client_email) {
    throw new Error("SERVICE_ACCOUNT_JSON missing or invalid");
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = { alg: "RS256", typ: "JWT" };
  const claim = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat,
    exp,
  };

  const enc = new TextEncoder();
  const unsigned = `${uint8ArrayToBase64Url(enc.encode(JSON.stringify(header)))}.${uint8ArrayToBase64Url(enc.encode(JSON.stringify(claim)))}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(unsigned)));
  const jwt = `${unsigned}.${uint8ArrayToBase64Url(sig)}`;

  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Failed to get FCM access token");
  }
  _fcmTokenCache = { token: data.access_token, expiresAt: now + 50 * 60 * 1000 };
  return data.access_token;
}

async function getRtdbAccessToken(env) {
  const now = Date.now();
  if (_rtdbTokenCache.token && now < _rtdbTokenCache.expiresAt) {
    return _rtdbTokenCache.token;
  }
  const sa = getServiceAccount(env);
  if (!sa || !sa.private_key || !sa.client_email) {
    throw new Error("SERVICE_ACCOUNT_JSON missing or invalid");
  }
  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = { alg: "RS256", typ: "JWT" };
  const claim = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",
    aud: "https://oauth2.googleapis.com/token",
    iat,
    exp,
  };
  const enc = new TextEncoder();
  const unsigned = `${uint8ArrayToBase64Url(enc.encode(JSON.stringify(header)))}.${uint8ArrayToBase64Url(enc.encode(JSON.stringify(claim)))}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(unsigned)));
  const jwt = `${unsigned}.${uint8ArrayToBase64Url(sig)}`;
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Failed to get RTDB access token");
  }
  _rtdbTokenCache = { token: data.access_token, expiresAt: now + 50 * 60 * 1000 };
  return data.access_token;
}

async function handleAdminConfigSave(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const perm = await getCallerPermission(request, body, scopeKey, env);
  if (!perm.allowed) {
    return jsonResponse(request, { error: "Admin permission required" }, 403);
  }
  const incoming = body.config && typeof body.config === "object" ? body.config : null;
  if (!incoming) {
    return jsonResponse(request, { error: "Missing config payload" }, 400);
  }
  const existing = await getDatabase(scopeKey, env);
  let merged = { ...existing, ...incoming };
  if (perm.tier === "subject") {
    const nextDb = { ...(existing.database || {}) };
    const inDb = incoming.database && typeof incoming.database === "object" ? incoming.database : {};
    for (const sub of perm.subjects) {
      if (Object.prototype.hasOwnProperty.call(inDb, sub)) {
        nextDb[sub] = inDb[sub];
      }
    }
    merged = { ...existing, database: nextDb };
  } else {
    merged.admins = Array.isArray(existing.admins) ? existing.admins : (Array.isArray(incoming.admins) ? incoming.admins : []);
    merged.subjectAdmins = (existing.subjectAdmins && typeof existing.subjectAdmins === "object")
      ? existing.subjectAdmins
      : (incoming.subjectAdmins || {});
  }
  const dbToken = await getRtdbAccessToken(env);
  const patchResp = await fetch(`${scopedDbBase(scopeKey, env)}/.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: JSON.stringify(merged) }),
  });
  if (!patchResp.ok) {
    const errTxt = await patchResp.text();
    return jsonResponse(request, { error: `RTDB write failed: ${errTxt}` }, 500);
  }
  return jsonResponse(request, { ok: true, scopeKey });
}

async function handleAdminGrades(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const perm = await getCallerPermission(request, body, scopeKey, env);
  if (!perm.allowed) {
    return jsonResponse(request, { error: "Admin permission required" }, 403);
  }
  const action = String(body.action || "").trim();
  const subjectName = String(body.subjectName || "").trim();
  const subjectKey = String(body.subjectKey || "").trim();
  if (perm.tier === "subject") {
    if (action === "import_auth") {
      return jsonResponse(request, { error: "Scope admin or owner required to import student accounts" }, 403);
    }
    if (!subjectName || !perm.subjects.includes(subjectName)) {
      return jsonResponse(request, { error: `Subject permission required for ${subjectName || "subject"}` }, 403);
    }
  }
  const dbToken = await getRtdbAccessToken(env);
  const base = scopedDbBase(scopeKey, env);
  const qAuth = `?access_token=${encodeURIComponent(dbToken)}`;
  const nowTs = Date.now();
  const timeStr = new Date(nowTs).toLocaleString("en-GB", { hour12: false });
  const writeAudit = async (auditAction, details) => {
    await fetch(`${base}/gradeAudit.json${qAuth}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: auditAction, details: details || "", by: perm.email || "admin", ts: nowTs, time: timeStr }),
    }).catch(() => { });
  };

  if (action === "import_auth") {
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (!entries.length) return jsonResponse(request, { error: "No account entries provided" }, 400);
    const patch = {};
    for (const item of entries) {
      const codeKey = String(item?.codeKey || "").trim();
      const passHash = String(item?.passHash || "").trim();
      if (!codeKey || !passHash) continue;
      patch[codeKey] = {
        number: String(item.number || "").trim(),
        code: String(item.code || codeKey).trim(),
        passHash,
        failedAttempts: 0,
        lockUntil: 0,
        updatedAt: nowTs,
      };
    }
    const resp = await fetch(`${base}/gradeAuth.json${qAuth}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!resp.ok) return jsonResponse(request, { error: "Failed to save gradeAuth" }, 500);
    await writeAudit("IMPORT_AUTH", `${Object.keys(patch).length} student accounts`);
    return jsonResponse(request, { ok: true, count: Object.keys(patch).length });
  }

  if (action === "import_grades") {
    if (!subjectName || !subjectKey) return jsonResponse(request, { error: "Subject is required" }, 400);
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (!entries.length) return jsonResponse(request, { error: "No grade entries provided" }, 400);
    const recResp = await fetch(`${base}/gradeRecords.json${qAuth}`);
    const allRecords = recResp.ok ? ((await recResp.json()) || {}) : {};
    const snapshot = {};
    Object.keys(allRecords).forEach((ck) => {
      const sc = Number(allRecords[ck]?.[subjectKey] || 0);
      if (Number.isFinite(sc) && sc !== 0) snapshot[ck] = sc;
    });
    await fetch(`${base}/gradeSnapshots/${encodeURIComponent(subjectKey)}.json${qAuth}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ts: nowTs, time: timeStr, data: snapshot }),
    });
    const updates = {};
    const accumulate = body.accumulate !== false;
    let updatedCount = 0;
    for (const item of entries) {
      const codeKey = String(item?.codeKey || "").trim();
      const score = Number(item?.score);
      if (!codeKey || !Number.isFinite(score)) continue;
      const prev = Number(allRecords[codeKey]?.[subjectKey] || 0);
      const nextVal = accumulate ? Math.round((prev + score) * 100) / 100 : Math.round(score * 100) / 100;
      updates[`gradeRecords/${codeKey}/${subjectKey}`] = nextVal;
      updatedCount++;
    }
    const patchResp = await fetch(`${base}/.json${qAuth}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    });
    if (!patchResp.ok) return jsonResponse(request, { error: "Failed to update gradeRecords" }, 500);
    await writeAudit("IMPORT_GRADES", `${subjectName}: ${updatedCount} rows`);
    return jsonResponse(request, { ok: true, count: updatedCount });
  }

  if (action === "set_release") {
    if (!subjectName || !subjectKey) return jsonResponse(request, { error: "Subject is required" }, 400);
    const released = !!body.released;
    const resp = await fetch(`${base}/gradeRelease/${encodeURIComponent(subjectKey)}.json${qAuth}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(released),
    });
    if (!resp.ok) return jsonResponse(request, { error: "Failed to update release state" }, 500);
    await writeAudit(released ? "RELEASE_SUBJECT" : "HIDE_SUBJECT", subjectName);
    return jsonResponse(request, { ok: true, released });
  }

  if (action === "rollback") {
    if (!subjectName || !subjectKey) return jsonResponse(request, { error: "Subject is required" }, 400);
    const snapResp = await fetch(`${base}/gradeSnapshots/${encodeURIComponent(subjectKey)}.json${qAuth}`);
    const snaps = snapResp.ok ? ((await snapResp.json()) || {}) : {};
    const entries = Object.entries(snaps).sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
    if (!entries.length) return jsonResponse(request, { error: "No snapshot available" }, 404);
    const snapshotData = entries[0][1]?.data || {};
    const recResp = await fetch(`${base}/gradeRecords.json${qAuth}`);
    const allRecords = recResp.ok ? ((await recResp.json()) || {}) : {};
    const updates = {};
    Object.keys(allRecords).forEach((ck) => {
      updates[`gradeRecords/${ck}/${subjectKey}`] = null;
    });
    Object.keys(snapshotData).forEach((ck) => {
      updates[`gradeRecords/${ck}/${subjectKey}`] = Number(snapshotData[ck]) || 0;
    });
    const patchResp = await fetch(`${base}/.json${qAuth}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    });
    if (!patchResp.ok) return jsonResponse(request, { error: "Rollback failed" }, 500);
    await writeAudit("ROLLBACK_SUBJECT", `${subjectName} restored to snapshot`);
    return jsonResponse(request, { ok: true });
  }

  if (action === "clear_record") {
    const codeKey = String(body.codeKey || "").trim();
    if (!codeKey) return jsonResponse(request, { error: "codeKey required" }, 400);
    await fetch(`${base}/gradeRecords/${encodeURIComponent(codeKey)}.json${qAuth}`, { method: "DELETE" });
    return jsonResponse(request, { ok: true });
  }

  return jsonResponse(request, { error: "Unknown grades action" }, 400);
}

async function handleAdminAudit(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const perm = await getCallerPermission(request, body, scopeKey, env);
  if (!perm.allowed) {
    return jsonResponse(request, { error: "Admin permission required" }, 403);
  }
  const isSubjectOnly = perm.tier === "subject";
  const allowedSubs = isSubjectOnly ? (perm.subjects || []) : null;
  const entryMatchesSubjects = (ent) => {
    if (!allowedSubs) return true;
    const rdSub = ent?.restoreData?.subject ? String(ent.restoreData.subject) : "";
    if (rdSub && allowedSubs.includes(rdSub)) return true;
    const tgt = String(ent?.target || "");
    return allowedSubs.some(s => tgt === s || tgt.startsWith(s + " ›") || tgt.startsWith(s + "/"));
  };
  const dbToken = await getRtdbAccessToken(env);
  const base = scopedDbBase(scopeKey, env);
  const qAuth = `?access_token=${encodeURIComponent(dbToken)}`;
  const action = String(body.action || "list").trim();
  const nowTs = Date.now();
  const timeStr = new Date(nowTs).toLocaleString("en-GB", { hour12: false });

  if (action === "list") {
    const resp = await fetch(`${base}/adminAudit.json${qAuth}`);
    const raw = resp.ok ? ((await resp.json()) || {}) : {};
    const entries = Object.entries(raw)
      .map(([id, v]) => ({ id, ...(v || {}) }))
      .filter(entryMatchesSubjects)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, 100);
    return jsonResponse(request, { ok: true, entries });
  }

  if (action === "log") {
    const entry = {
      action: String(body.auditAction || "CHANGE").trim(),
      target: String(body.target || "").trim(),
      details: String(body.details || "").trim(),
      actor: perm.email || "admin",
      ts: nowTs,
      time: timeStr,
      restoreData: body.restoreData || null,
      restored: false,
    };
    if (isSubjectOnly && !entryMatchesSubjects(entry)) {
      return jsonResponse(request, { error: "Forbidden: subject admin audit scope mismatch" }, 403);
    }
    const resp = await fetch(`${base}/adminAudit.json${qAuth}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
    });
    const resJson = await resp.json().catch(() => ({}));
    return jsonResponse(request, { ok: true, id: resJson.name || "" });
  }

  if (action === "restore") {
    const entryId = String(body.entryId || "").trim();
    if (!entryId) return jsonResponse(request, { error: "entryId required" }, 400);
    const eResp = await fetch(`${base}/adminAudit/${encodeURIComponent(entryId)}.json${qAuth}`);
    const entry = eResp.ok ? await eResp.json() : null;
    if (!entry || !entry.restoreData) {
      return jsonResponse(request, { error: "No restorable snapshot found" }, 404);
    }
    if (isSubjectOnly && !entryMatchesSubjects(entry)) {
      return jsonResponse(request, { error: "Forbidden: cannot restore outside your assigned subject(s)" }, 403);
    }
    const existing = await getDatabase(scopeKey, env);
    const db = existing.database && typeof existing.database === "object" ? { ...existing.database } : {};
    const rd = entry.restoreData;
    if (rd.kind === "subject" && rd.subject) {
      db[rd.subject] = rd.payload || { doctors: [] };
    } else if (rd.kind === "doctor" && rd.subject && rd.doctor) {
      if (!db[rd.subject]) db[rd.subject] = { doctors: [] };
      if (!Array.isArray(db[rd.subject].doctors)) db[rd.subject].doctors = [];
      if (!db[rd.subject].doctors.includes(rd.doctor)) db[rd.subject].doctors.push(rd.doctor);
      db[rd.subject][rd.doctor] = rd.payload || { root: [] };
    } else if ((rd.kind === "folder" || rd.kind === "file") && rd.subject && rd.doctor && rd.payload) {
      if (!db[rd.subject]) db[rd.subject] = { doctors: [] };
      if (!Array.isArray(db[rd.subject].doctors)) db[rd.subject].doctors = [];
      if (!db[rd.subject].doctors.includes(rd.doctor)) db[rd.subject].doctors.push(rd.doctor);
      if (!db[rd.subject][rd.doctor]) db[rd.subject][rd.doctor] = { root: [] };
      if (!Array.isArray(db[rd.subject][rd.doctor].root)) db[rd.subject][rd.doctor].root = [];
      let targetList = db[rd.subject][rd.doctor].root;
      const folderPath = Array.isArray(rd.folderPath) ? rd.folderPath : [];
      for (const fname of folderPath) {
        let fObj = targetList.find((x) => x && x.type === "folder" && x.name === fname);
        if (!fObj) {
          fObj = { id: "restored_" + nowTs, name: fname, type: "folder", children: [] };
          targetList.push(fObj);
        }
        if (!Array.isArray(fObj.children)) fObj.children = [];
        targetList = fObj.children;
      }
      targetList.push(rd.payload);
    } else {
      return jsonResponse(request, { error: "Unsupported restore snapshot" }, 400);
    }
    const merged = { ...existing, database: db };
    const patchResp = await fetch(`${base}/.json${qAuth}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: JSON.stringify(merged) }),
    });
    if (!patchResp.ok) return jsonResponse(request, { error: "Failed to restore database" }, 500);
    if (rd.waBotFileId && env.CHAT_DB) {
      await env.CHAT_DB.prepare("UPDATE wa_bot_files SET deleted_at=NULL WHERE id=?").bind(rd.waBotFileId).run().catch(() => { });
    }
    await fetch(`${base}/adminAudit/${encodeURIComponent(entryId)}.json${qAuth}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restored: true, restoredBy: perm.email || "admin", restoredAt: nowTs }),
    }).catch(() => { });
    await fetch(`${base}/adminAudit.json${qAuth}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "RESTORE",
        target: entry.target || "",
        details: `Restored ${rd.kind}: ${entry.target || ""}`,
        actor: perm.email || "admin",
        ts: nowTs,
        time: timeStr,
        restoreData: null,
        restored: false,
      }),
    }).catch(() => { });
    return jsonResponse(request, { ok: true, database: db });
  }

  return jsonResponse(request, { error: "Unknown audit action" }, 400);
}

async function handleAdminPermissions(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const perm = await getCallerPermission(request, body, scopeKey, env);
  if (!perm.allowed || perm.tier !== "owner") {
    return jsonResponse(request, { error: "Owner permission required" }, 403);
  }
  const admins = Array.isArray(body.admins)
    ? [...new Set(body.admins.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))]
    : [];
  const subIn = body.subjectAdmins && typeof body.subjectAdmins === "object" ? body.subjectAdmins : {};
  const cleanSub = {};
  const escapedSub = {};
  for (const [k, arr] of Object.entries(subIn)) {
    const em = decodeRtdbEmailKey(k);
    if (!em || !Array.isArray(arr) || arr.length === 0) continue;
    const uniq = [...new Set(arr.map((s) => String(s || "").trim()).filter(Boolean))];
    if (uniq.length > 0) {
      cleanSub[em] = uniq;
      escapedSub[em.replace(/\./g, ",")] = uniq;
    }
  }
  const rtdb = await getDatabase(scopeKey, env);
  rtdb.admins = admins;
  rtdb.subjectAdmins = cleanSub;
  const dbToken = await getRtdbAccessToken(env);
  const patchResp = await fetch(`${scopedDbBase(scopeKey, env)}/.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      data: JSON.stringify(rtdb),
      CONFIG: { admins, subjectAdmins: escapedSub },
    }),
  });
  if (!patchResp.ok) {
    const errTxt = await patchResp.text();
    return jsonResponse(request, { error: `RTDB write failed: ${errTxt}` }, 500);
  }
  return jsonResponse(request, { ok: true, scopeKey, admins, subjectAdmins: cleanSub });
}

async function sendFcmTokens(tokens, title, body, userTokensMap, scopeKey, env, extraData = null) {
  if (!tokens || tokens.length === 0) return { success: 0, failure: 0 };
  const sa = getServiceAccount(env);
  const projectId = sa?.project_id || "libirary-b2424";
  const accessToken = await getFcmAccessToken(env);
  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
  const dataPayload = extraData && typeof extraData === "object"
    ? Object.fromEntries(Object.entries(extraData).map(([k, v]) => [k, String(v ?? "")]))
    : undefined;

  let success = 0;
  let failure = 0;
  const invalidTokens = new Set();

  // Send in bounded parallel batches of 15
  for (let i = 0; i < tokens.length; i += 15) {
    const batch = tokens.slice(i, i + 15);
    await Promise.all(
      batch.map(async (token) => {
        try {
          const msgObj = {
            token,
            notification: { title, body },
            android: {
              priority: "HIGH",
              notification: {
                channel_id: "orvix_default_v2",
                icon: "ic_stat_orvix",
                sound: "default",
                color: "#0EA5E9",
                visibility: "PUBLIC",
              },
            },
            apns: { headers: { "apns-priority": "10" } },
            webpush: {
              notification: { icon: APP_ICON_URL, badge: APP_ICON_URL },
            },
          };
          if (dataPayload) msgObj.data = dataPayload;
          const resp = await fetch(fcmUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ message: msgObj }),
          });
          if (resp.ok) {
            success++;
          } else {
            failure++;
            const errTxt = await resp.text();
            if (
              errTxt.includes("UNREGISTERED") ||
              errTxt.includes("INVALID_ARGUMENT") ||
              errTxt.includes("NotRegistered")
            ) {
              invalidTokens.add(token);
            }
          }
        } catch {
          failure++;
        }
      })
    );
  }

  if (invalidTokens.size > 0 && userTokensMap) {
    const base = scopedDbBase(scopeKey, env);
    for (const [safeEmail, userData] of Object.entries(userTokensMap)) {
      if (userData && typeof userData === "object" && Array.isArray(userData.tokens)) {
        const filtered = userData.tokens.filter((t) => !invalidTokens.has(t));
        if (filtered.length !== userData.tokens.length) {
          userData.tokens = filtered;
          await fetch(`${base}/userTokens/${encodeURIComponent(safeEmail)}.json`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(userData),
          }).catch(() => { });
        }
      }
    }
  }

  return { success, failure };
}

async function sendFcmAll(title, body, scopeKey, env, extraData = null) {
  try {
    let qAuth = "";
    try {
      const dbToken = await getRtdbAccessToken(env);
      if (dbToken) qAuth = `?access_token=${encodeURIComponent(dbToken)}`;
    } catch { }
    const resp = await fetch(`${scopedDbBase(scopeKey, env)}/userTokens.json${qAuth}`);
    if (!resp.ok) return { success: 0, failure: 0 };
    const userTokens = await resp.json();
    if (!userTokens) return { success: 0, failure: 0 };
    const tokens = [];
    for (const userData of Object.values(userTokens)) {
      if (Array.isArray(userData)) tokens.push(...userData);
      else if (userData && Array.isArray(userData.tokens)) tokens.push(...userData.tokens);
    }
    return await sendFcmTokens([...new Set(tokens)], title, body, userTokens, scopeKey, env, extraData);
  } catch {
    return { success: 0, failure: 0 };
  }
}

async function sendFcmNewFiles(title, body, scopeKey, env, extraData = { type: "new_file" }) {
  try {
    let qAuth = "";
    try {
      const dbToken = await getRtdbAccessToken(env);
      if (dbToken) qAuth = `?access_token=${encodeURIComponent(dbToken)}`;
    } catch { }
    const resp = await fetch(`${scopedDbBase(scopeKey, env)}/userTokens.json${qAuth}`);
    if (!resp.ok) return { success: 0, failure: 0 };
    const userTokens = await resp.json();
    if (!userTokens) return { success: 0, failure: 0 };
    const tokens = [];
    for (const userData of Object.values(userTokens)) {
      if (Array.isArray(userData)) {
        tokens.push(...userData);
      } else if (userData && typeof userData === "object" && userData.newFilesEnabled !== false && Array.isArray(userData.tokens)) {
        tokens.push(...userData.tokens);
      }
    }
    return await sendFcmTokens([...new Set(tokens)], title, body, userTokens, scopeKey, env, extraData);
  } catch {
    return { success: 0, failure: 0 };
  }
}

// ==========================================
// 3. Google Drive Helpers
// ==========================================
async function getDriveAccessToken(env) {
  const now = Date.now();
  if (_driveTokenCache.token && now < _driveTokenCache.expiresAt) {
    return _driveTokenCache.token;
  }
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REFRESH_TOKEN) {
    throw new Error("Google Drive OAuth secrets not configured");
  }
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Drive token refresh failed");
  }
  _driveTokenCache = { token: data.access_token, expiresAt: now + 50 * 60 * 1000 };
  return data.access_token;
}

async function getOrCreateDriveFolder(accessToken, name, parentId) {
  const escapedName = name.replace(/'/g, "\\'");
  const q = `name='${escapedName}' and '${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const searchResp = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const searchData = await searchResp.json();
  if (searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createResp = await fetch("https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId],
    }),
  });
  const created = await createResp.json();
  if (!created.id) throw new Error(`Failed to create Drive folder: ${name}`);
  return created.id;
}

async function uploadToDriveMultipart(accessToken, file, parentId) {
  const boundary = "orvix_drive_boundary_" + crypto.randomUUID().replace(/-/g, "");
  const metadataJson = JSON.stringify({
    name: file.name || "uploaded_file",
    parents: [parentId],
  });
  const mimeType = file.type || "application/octet-stream";
  const enc = new TextEncoder();

  const part1 = enc.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n` +
    `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
  );
  const fileBytes = new Uint8Array(await file.arrayBuffer());
  const part3 = enc.encode(`\r\n--${boundary}--`);

  const body = new Uint8Array(part1.length + fileBytes.length + part3.length);
  body.set(part1, 0);
  body.set(fileBytes, part1.length);
  body.set(part3, part1.length + fileBytes.length);

  const resp = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  const uploaded = await resp.json();
  if (!resp.ok || !uploaded.id) {
    throw new Error(uploaded.error?.message || "Drive upload failed");
  }

  // Make file public
  await fetch(`https://www.googleapis.com/drive/v3/files/${uploaded.id}/permissions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ type: "anyone", role: "reader" }),
  });

  return uploaded;
}

// ==========================================
// 4. Route Handlers
// ==========================================
function buildScopeBotName(scopeKey) {
  const parts = String(scopeKey || "").split("__");
  const depRaw = (parts[0] || "").toLowerCase();
  const yLower = (parts[1] || "second").toLowerCase();
  const tLower = (parts[2] || "term2").toLowerCase();
  const termStr = tLower === "term1" || tLower === "t1" ? "T1" : "T2";
  if (yLower === "prep" || depRaw.includes("اعدادي") || depRaw.includes("basic engineering")) {
    return `Prep ${termStr}`;
  }
  const yearStr = { first: "1st", second: "2nd", third: "3rd", fourth: "4th" }[yLower] || "2nd";
  let deptStr = "MEC";
  if (depRaw.includes("geomatics") || depRaw.includes("مساح")) deptStr = "Geomatics";
  else if (depRaw.includes("architectural") || depRaw.includes("عمار")) deptStr = "ARCH";
  else if (depRaw.includes("civil") || depRaw.includes("مدن")) deptStr = "Civil";
  else if (depRaw.includes("communications") || depRaw.includes("اتصال")) deptStr = "COMM";
  else if (depRaw.includes("electrical") || depRaw.includes("كهرب")) deptStr = "ELEC";
  else if (depRaw.includes("mechanical") || depRaw.includes("ميكانيك")) deptStr = "MEC";
  return `${yearStr} ${deptStr} ${termStr}`;
}

async function formatScopeDriveName(scopeKey, env) {
  try {
    const rtdb = await getDatabase(scopeKey, env);
    if (rtdb && typeof rtdb.botName === "string" && rtdb.botName.trim() && !/^University Library/i.test(rtdb.botName.trim())) {
      return rtdb.botName.trim().replace(/[\\/]/g, "-");
    }
  } catch { }
  return buildScopeBotName(scopeKey).replace(/[\\/]/g, "-");
}

async function getOrCreateScopeDriveFolder(accessToken, scopeKey, scopeName, scopesFolderId) {
  const q = encodeURIComponent(`'${scopesFolderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='scopeKey' and value='${scopeKey.replace(/'/g, "\\'")}' }`);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json();
  if (Array.isArray(data.files) && data.files.length > 0) {
    const existing = data.files[0];
    if (existing.name !== scopeName) {
      await fetch(`https://www.googleapis.com/drive/v3/files/${existing.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: scopeName }),
      });
    }
    return existing.id;
  }
  const createRes = await fetch("https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: scopeName,
      mimeType: "application/vnd.google-apps.folder",
      parents: [scopesFolderId],
      appProperties: { scopeKey },
    }),
  });
  const created = await createRes.json();
  if (!created.id) throw new Error(`Failed to create Drive scope folder "${scopeName}": ${JSON.stringify(created)}`);
  return created.id;
}

async function mergeDriveFolderInto(accessToken, srcFolderId, dstFolderId) {
  const q = encodeURIComponent(`'${srcFolderId}' in parents and trashed=false`);
  const srcRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType)&pageSize=100`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const srcFiles = (await srcRes.json()).files || [];
  const dstQ = encodeURIComponent(`'${dstFolderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const dstRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${dstQ}&fields=files(id,name)&pageSize=100`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const dstFolders = (await dstRes.json()).files || [];
  const moved = [];
  for (const f of srcFiles) {
    if (f.mimeType === "application/vnd.google-apps.folder") {
      const match = dstFolders.find((d) => d.name === f.name);
      if (match) {
        const sub = await mergeDriveFolderInto(accessToken, f.id, match.id);
        moved.push(...sub);
        await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        continue;
      }
    }
    await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?addParents=${encodeURIComponent(dstFolderId)}&removeParents=${encodeURIComponent(srcFolderId)}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    moved.push({ id: f.id, name: f.name, to: dstFolderId });
  }
  return moved;
}

async function handleAdminDriveCanonicalize(request, env) {
  const body = await request.json().catch(() => ({}));
  const perm = await getCallerPermission(request, body, normalizeScopeKey(body.scopeKey, env), env);
  if (!perm.allowed || perm.tier !== "owner") {
    return jsonResponse(request, { error: "Owner permission required" }, 403);
  }
  const accessToken = await getDriveAccessToken(env);
  const dbToken = await getRtdbAccessToken(env);
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const scopeNames = body.scopeNames && typeof body.scopeNames === "object" ? body.scopeNames : {};
  const rtdbUpdated = [];
  for (const [sk, newName] of Object.entries(scopeNames)) {
    const rtdb = await getDatabase(sk, env);
    rtdb.botName = newName;
    const r = await fetch(`${base}/scopes/${encodeURIComponent(sk)}.json?access_token=${encodeURIComponent(dbToken)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: JSON.stringify(rtdb) }),
    });
    if (r.ok) rtdbUpdated.push({ scopeKey: sk, botName: newName });
  }
  const scopesRootId = body.scopesRootId || "1wOSHn8MGaDIr2ZcuuC7JRXWvq5Yz6KPh";
  const mappings = Array.isArray(body.mappings) ? body.mappings : [];
  const renamed = [];
  for (const m of mappings) {
    const scopeName = scopeNames[m.scopeKey] || await formatScopeDriveName(m.scopeKey, env);
    let targetId = m.folderId;
    if (!targetId) {
      const q = encodeURIComponent(`'${scopesRootId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='scopeKey' and value='${m.scopeKey.replace(/'/g, "\\'")}' }`);
      const sr = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const sd = await sr.json();
      if (Array.isArray(sd.files) && sd.files.length > 0) targetId = sd.files[0].id;
    }
    if (!targetId) continue;
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${targetId}?supportsAllDrives=true`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: scopeName, appProperties: { scopeKey: m.scopeKey } }),
    });
    const d = await r.json();
    renamed.push({ scopeKey: m.scopeKey, folderId: targetId, ok: r.ok, status: r.status, response: d });
  }
  let merged = [];
  let deletedDuplicate = false;
  if (body.duplicateFolderId && body.canonicalFolderId) {
    merged = await mergeDriveFolderInto(accessToken, body.duplicateFolderId, body.canonicalFolderId);
    const delR = await fetch(`https://www.googleapis.com/drive/v3/files/${body.duplicateFolderId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    deletedDuplicate = delR.ok;
  }
  return jsonResponse(request, { ok: true, rtdbUpdated, renamed, merged, deletedDuplicate });
}

async function handleUploadFile(request, env) {
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file === "string") {
    return jsonResponse(request, { error: "No file" }, 400);
  }

  const subject = String(form.get("subject") || "");
  const doctor = String(form.get("doctor") || "");
  const folderPath = String(form.get("folder_path") || "");
  const notify = String(form.get("notify") ?? "true") === "true";
  const scopeKey = normalizeScopeKey(form.get("scopeKey"), env);
  const idToken = String(form.get("idToken") || "");
  const adminEmail = String(form.get("adminEmail") || "");
  const adminPassword = String(form.get("adminPassword") || "");

  const perm = await getCallerPermission(request, { idToken, adminEmail, adminPassword }, scopeKey, env);
  if (!perm.allowed) {
    return jsonResponse(request, { error: "Admin authentication required to upload files" }, 403);
  }
  if (perm.tier === "subject") {
    if (!subject || !perm.subjects.includes(subject)) {
      return jsonResponse(request, { error: "Forbidden: subject outside your assigned admin permissions" }, 403);
    }
  }

  try {
    const accessToken = await getDriveAccessToken(env);
    const scopeFolderName = await formatScopeDriveName(scopeKey, env);
    let currentFolderId = env.DRIVE_FOLDER_ID || "1T0MwUb-dc3UN3hMjrio1GVT6lm1mQl4Q";
    currentFolderId = await getOrCreateDriveFolder(accessToken, "Scopes", currentFolderId);
    currentFolderId = await getOrCreateScopeDriveFolder(accessToken, scopeKey, scopeFolderName, currentFolderId);
    if (subject) currentFolderId = await getOrCreateDriveFolder(accessToken, subject, currentFolderId);
    if (doctor) currentFolderId = await getOrCreateDriveFolder(accessToken, doctor, currentFolderId);

    if (folderPath) {
      for (const rawPart of folderPath.split("/")) {
        const part = rawPart.trim();
        if (part) currentFolderId = await getOrCreateDriveFolder(accessToken, part, currentFolderId);
      }
    }

    const uploaded = await uploadToDriveMultipart(accessToken, file, currentFolderId);
    let notifResult = null;
    if (notify) {
      const locationStr = [subject, doctor, folderPath].filter(Boolean).join(" › ");
      notifResult = await sendFcmNewFiles(
        `📂 New file — ${subject || "Study Material"}`,
        `${file.name}${locationStr ? " (" + locationStr + ")" : ""}`,
        scopeKey,
        env,
        { type: "new_file", subject, doctor, folderPath, fileName: file.name }
      );
    }

    return jsonResponse(request, {
      success: true,
      fileId: uploaded.id,
      fileName: file.name,
      link: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
      scopeKey,
      notifResult,
    });
  } catch (err) {
    return jsonResponse(request, { error: err.message || String(err) }, 500);
  }
}

async function handleSendNotification(request, env) {
  const data = await request.json().catch(() => ({}));
  const title = data.title || "";
  const body = data.body || "";
  const scopeKey = normalizeScopeKey(data.scopeKey, env);
  if (!title || !body) {
    return jsonResponse(request, { error: "title and body required" }, 400);
  }
  const perm = await getCallerPermission(request, data, scopeKey, env);
  if (!perm.allowed) {
    return jsonResponse(request, { error: "Admin authorization required to send notifications" }, 403);
  }
  if (perm.tier === "subject") {
    const targetSubject = String(data.subject || "").trim();
    if (!targetSubject || !perm.subjects.includes(targetSubject)) {
      return jsonResponse(request, { error: "Forbidden: notifications restricted to your assigned subject(s)" }, 403);
    }
  }
  const extraData = (data.data && typeof data.data === "object")
    ? data.data
    : { type: data.type || "announcement", subject: data.subject || "", doctor: data.doctor || "" };
  const res = await sendFcmAll(title, body, scopeKey, env, extraData);
  return jsonResponse(request, res);
}

async function handleRegisterToken(request, env) {
  const data = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(data.scopeKey, env);
  const safeKey = String(data.safeKey || "").trim().replace(/[.#$\[\]/]/g, "_");
  if (!safeKey) return jsonResponse(request, { error: "safeKey required" }, 400);
  const dbToken = await getRtdbAccessToken(env);
  const base = scopedDbBase(scopeKey, env);
  const qAuth = `?access_token=${encodeURIComponent(dbToken)}`;

  if (data.action === "set_new_files") {
    const enabled = Boolean(data.newFilesEnabled);
    const resp = await fetch(`${base}/userTokens/${encodeURIComponent(safeKey)}/newFilesEnabled.json${qAuth}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(enabled),
    });
    return jsonResponse(request, { ok: resp.ok, newFilesEnabled: enabled });
  }

  const token = String(data.token || "").trim();
  if (!token || token.length < 10) return jsonResponse(request, { error: "valid token required" }, 400);
  const newFilesEnabled = data.newFilesEnabled !== false;
  const prefix = token.split(":")[0];

  // Move semantics: remove this device token from every OTHER scope so it only has ONE active scope binding
  const removedFromScopes = [];
  try {
    const allScopes = await getAllScopeKeys(env);
    for (const otherScope of allScopes) {
      if (otherScope === scopeKey) continue;
      const otherBase = scopedDbBase(otherScope, env);
      const utResp = await fetch(`${otherBase}/userTokens.json${qAuth}`);
      if (!utResp.ok) continue;
      const utMap = await utResp.json();
      if (!utMap || typeof utMap !== "object") continue;
      for (const [uKey, uVal] of Object.entries(utMap)) {
        const arr = Array.isArray(uVal) ? uVal : (uVal && Array.isArray(uVal.tokens) ? uVal.tokens : null);
        if (!arr) continue;
        const nextArr = arr.filter((t) => t && t !== token && t.split(":")[0] !== prefix);
        if (nextArr.length !== arr.length) {
          removedFromScopes.push(otherScope);
          if (nextArr.length === 0) {
            await fetch(`${otherBase}/userTokens/${encodeURIComponent(uKey)}.json${qAuth}`, { method: "DELETE" });
          } else {
            const bodyObj = Array.isArray(uVal) ? nextArr : { ...uVal, tokens: nextArr };
            await fetch(`${otherBase}/userTokens/${encodeURIComponent(uKey)}.json${qAuth}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(bodyObj),
            });
          }
        }
      }
    }
  } catch { }

  let tokens = [];
  try {
    const readResp = await fetch(`${base}/userTokens/${encodeURIComponent(safeKey)}.json${qAuth}`);
    const existing = readResp.ok ? await readResp.json() : null;
    if (existing && typeof existing === "object" && Array.isArray(existing.tokens)) tokens = existing.tokens;
    else if (Array.isArray(existing)) tokens = existing;
  } catch { }
  tokens = tokens.filter((t) => t && t !== token && t.split(":")[0] !== prefix);
  tokens.push(token);
  const putResp = await fetch(`${base}/userTokens/${encodeURIComponent(safeKey)}.json${qAuth}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tokens, newFilesEnabled }),
  });
  return jsonResponse(request, { ok: putResp.ok, scopeKey, tokensCount: tokens.length, removedFromScopes });
}

async function handleDebugTokens(request, env) {
  const url = new URL(request.url);
  const scopeKey = normalizeScopeKey(url.searchParams.get("scopeKey"), env);
  const idToken = String(url.searchParams.get("idToken") || "").trim();
  const authorized = await isAuthorizedAdmin(request, { idToken }, scopeKey, env);
  if (!authorized) {
    return jsonResponse(request, { error: "Admin privileges required" }, 403);
  }
  const resp = await fetch(`${scopedDbBase(scopeKey, env)}/userTokens.json`);
  const data = (await resp.json().catch(() => ({}))) || {};
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (Array.isArray(v)) out[k] = { tokens: v.length };
    else if (v && typeof v === "object") {
      out[k] = { tokens: (v.tokens || []).length, newFilesEnabled: Boolean(v.newFilesEnabled) };
    }
  }
  return jsonResponse(request, out);
}

async function handleTranscribe(request, env) {
  const geminiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!geminiKey) {
    return jsonResponse(request, { error: { message: "GEMINI_API_KEY غير مضبوط على السيرفر" } }, 500);
  }
  const form = await request.formData();
  const audioFile = form.get("file");
  if (!audioFile || typeof audioFile === "string") {
    return jsonResponse(request, { error: { message: "لا يوجد ملف صوتي" } }, 400);
  }

  const arrayBuf = await audioFile.arrayBuffer();
  const bytes = new Uint8Array(arrayBuf);
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const base64Audio = btoa(bin);
  const mimeType = (audioFile.type || "audio/webm").split(";")[0].trim() || "audio/webm";

  const promptText = [
    "Transcribe this university lecture or student voice note accurately.",
    "- The speaker may use Egyptian Arabic (العامية المصرية), Modern Standard Arabic, English, or Egyptian Arabic mixed with English engineering/academic terms.",
    "- Handle low-volume, distant, or noisy recordings carefully.",
    "- Sanity-check your own output before returning: if any word or phrase looks like implausible gibberish, correct it from context; if a segment is genuinely unintelligible, briefly note '[unclear audio]' or state briefly that the audio was unclear instead of inventing nonsense.",
    "- Return only the transcription text with no extra preamble."
  ].join("\n");

  const modelsToTry = ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-flash-latest"];
  let resp = null;
  let rawText = "";
  let data = {};
  for (const modelName of modelsToTry) {
    resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: promptText },
                { inline_data: { mime_type: mimeType, data: base64Audio } },
              ],
            },
          ],
          generationConfig: { temperature: 0.1 },
        }),
      }
    );
    rawText = await resp.text();
    data = {};
    try { data = JSON.parse(rawText); } catch { }
    if (resp.ok || (resp.status !== 429 && resp.status !== 503)) break;
  }
  if (!resp.ok) {
    return jsonResponse(request, { error: { message: data?.error?.message || `Gemini HTTP ${resp.status}: ${rawText.slice(0, 150)}` } }, 500);
  }
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
  return jsonResponse(request, { text });
}

async function handleSummarize(request, env) {
  const groqKey = String(env.GROQ_API_KEY || "").trim();
  if (!groqKey) {
    return jsonResponse(request, { error: "GROQ_API_KEY غير مضبوط على السيرفر" }, 500);
  }
  const body = await request.json().catch(() => ({}));
  const text = String(body.text || "").trim();
  if (!text) return jsonResponse(request, { error: "لا يوجد نص للتلخيص" }, 400);

  const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${groqKey}`,
      "Content-Type": "application/json",
      "User-Agent": "ORVIX-EDU-Worker/1.0",
      Accept: "application/json",
    },
    body: JSON.stringify({
      model: GROQ_CHAT_MODEL,
      messages: [
        { role: "system", content: "لخص النص التالي بالعربية في نقاط قصيرة وواضحة، من غير أي مقدمات." },
        { role: "user", content: text },
      ],
      temperature: 0.3,
    }),
  });
  const rawText = await resp.text();
  let data = {};
  try { data = JSON.parse(rawText); } catch { }
  if (!resp.ok) return jsonResponse(request, { error: data?.error?.message || `Groq HTTP ${resp.status}: ${rawText.slice(0, 150)}` }, 500);
  return jsonResponse(request, { summary: data.choices?.[0]?.message?.content || "" });
}

async function handleAiChat(request, env) {
  const groqKey = String(env.GROQ_API_KEY || "").trim();
  if (!groqKey) {
    return jsonResponse(request, { reply: "عذرًا، مفتاح GROQ مش مضبوط على السيرفر." });
  }
  const body = await request.json().catch(() => ({}));
  const systemMsg = body.system || "";
  const messagesIn = Array.isArray(body.messages) ? body.messages : [];
  const groqMessages = [];
  if (systemMsg) groqMessages.push({ role: "system", content: systemMsg });

  for (const m of messagesIn) {
    const role = m.role || "user";
    let content = m.content || "";
    if (Array.isArray(content)) {
      content = content
        .map((part) => {
          if (part.type === "text") return part.text || "";
          if (part.type === "image") return "[مرفق صورة من المستخدم - غير مدعوم حاليًا]";
          if (part.type === "document") return "[مرفق ملف PDF من المستخدم - غير مدعوم حاليًا]";
          return "";
        })
        .join("\n");
    }
    groqMessages.push({ role, content });
  }

  const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${groqKey}`,
      "Content-Type": "application/json",
      "User-Agent": "ORVIX-EDU-Worker/1.0",
      Accept: "application/json",
    },
    body: JSON.stringify({
      model: GROQ_CHAT_MODEL,
      messages: groqMessages,
      temperature: 0.5,
    }),
  });
  const rawText = await resp.text();
  let data = {};
  try { data = JSON.parse(rawText); } catch { }
  if (!resp.ok) {
    return jsonResponse(request, {
      reply: "حصل خطأ في الاتصال بالمساعد الذكي.",
      error: data?.error?.message || `Groq HTTP ${resp.status}`,
    }, 502);
  }
  return jsonResponse(request, { reply: data.choices?.[0]?.message?.content || "" });
}

// ==========================================
// 5. Community Chat Endpoints (Cloudflare D1)
// ==========================================
async function handleChatRoutes(request, url, env) {
  const path = url.pathname;
  const db = env.CHAT_DB;

  if (path === "/chat/config" && request.method === "GET") {
    return jsonResponse(request, {
      ok: true,
      cloudinaryCloudName: env.CLOUDINARY_CLOUD_NAME || "",
      cloudinaryUploadPreset: env.CLOUDINARY_UPLOAD_PRESET || "",
    });
  }

  if (path === "/chat/groups" && request.method === "GET") {
    const scopeKey = normalizeScopeKey(url.searchParams.get("scopeKey"), env);
    const rtdb = await getDatabase(scopeKey, env);
    const subjects = Object.keys(rtdb.database || {});
    const groups = [{ id: "general", name: "General", type: "general" }];
    for (const sub of subjects) {
      groups.push({ id: `subject::${sub}`, name: sub, type: "subject" });
    }
    return jsonResponse(request, { ok: true, groups });
  }

  if (path === "/chat/register" && request.method === "POST") {
    const data = await request.json().catch(() => ({}));
    const scopeKey = normalizeScopeKey(data.scopeKey, env);
    const name = String(data.name || "").trim();
    const phone = String(data.phone || "").trim();
    const idToken = String(data.idToken || "").trim();
    const studentCode = String(data.studentCode || "").trim();
    if (!name || !phone) return jsonResponse(request, { error: "name and phone required" }, 400);

    let email = "";
    let uid = "";
    if (idToken) {
      const decoded = await verifyFirebaseIdToken(idToken, env);
      if (decoded) {
        email = decoded.email;
        uid = decoded.uid;
      }
    }
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO chat_members(scope_key, phone, name, email, uid, student_code, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope_key, phone) DO UPDATE SET
           name=excluded.name,
           email=CASE WHEN excluded.email != '' THEN excluded.email ELSE email END,
           uid=CASE WHEN excluded.uid != '' THEN excluded.uid ELSE uid END,
           student_code=CASE WHEN excluded.student_code != '' THEN excluded.student_code ELSE student_code END`
      )
      .bind(scopeKey, phone, name, email, uid, studentCode, now)
      .run();

    return jsonResponse(request, { ok: true });
  }

  if (path === "/chat/messages" && request.method === "GET") {
    const scopeKey = normalizeScopeKey(url.searchParams.get("scopeKey"), env);
    const groupId = String(url.searchParams.get("groupId") || "general").trim() || "general";
    const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get("limit") || "50", 10) || 50));
    const beforeId = url.searchParams.get("beforeId");

    const stmt = beforeId
      ? db
        .prepare(
          "SELECT * FROM chat_messages WHERE scope_key=? AND group_id=? AND id < ? ORDER BY id DESC LIMIT ?"
        )
        .bind(scopeKey, groupId, parseInt(beforeId, 10), limit)
      : db
        .prepare("SELECT * FROM chat_messages WHERE scope_key=? AND group_id=? ORDER BY id DESC LIMIT ?")
        .bind(scopeKey, groupId, limit);

    const { results: rows = [] } = await stmt.all();
    const msgIds = rows.map((r) => r.id);
    const reactionMap = {};
    const readMap = {};

    if (msgIds.length > 0) {
      const qMarks = msgIds.map(() => "?").join(",");
      const rxRes = await db
        .prepare(
          `SELECT message_id, reaction, COUNT(*) as c FROM chat_reactions WHERE scope_key=? AND group_id=? AND message_id IN (${qMarks}) GROUP BY message_id, reaction`
        )
        .bind(scopeKey, groupId, ...msgIds)
        .all();
      for (const rr of rxRes.results || []) {
        if (!reactionMap[rr.message_id]) reactionMap[rr.message_id] = {};
        reactionMap[rr.message_id][rr.reaction] = rr.c;
      }

      const rdRes = await db
        .prepare(
          `SELECT message_id, COUNT(*) as c FROM chat_reads WHERE scope_key=? AND group_id=? AND message_id IN (${qMarks}) GROUP BY message_id`
        )
        .bind(scopeKey, groupId, ...msgIds)
        .all();
      for (const sr of rdRes.results || []) {
        readMap[sr.message_id] = sr.c;
      }
    }

    const messages = rows.reverse().map((r) => ({
      ...r,
      reactions: reactionMap[r.id] || {},
      read_count: readMap[r.id] || 0,
    }));

    return jsonResponse(request, { ok: true, messages });
  }

  if (path === "/chat/messages" && request.method === "POST") {
    const data = await request.json().catch(() => ({}));
    const scopeKey = normalizeScopeKey(data.scopeKey, env);
    const groupId = String(data.groupId || "general").trim() || "general";
    const senderName = String(data.senderName || "").trim();
    const senderPhone = String(data.senderPhone || "").trim();
    const messageType = String(data.messageType || "text").trim() || "text";
    const messageText = String(data.messageText || "").trim();
    const mediaUrl = String(data.mediaUrl || "").trim();
    const idToken = String(data.idToken || "").trim();

    if (!senderName || !senderPhone) return jsonResponse(request, { error: "sender required" }, 400);
    if (messageType === "text" && !messageText) return jsonResponse(request, { error: "messageText required" }, 400);

    let actorIsAdmin = false;
    if (idToken) {
      const decoded = await verifyFirebaseIdToken(idToken, env);
      if (decoded?.email) actorIsAdmin = await isScopeAdmin(scopeKey, decoded.email, env);
    }

    const lockRow = await db
      .prepare("SELECT is_locked FROM chat_group_settings WHERE scope_key=? AND group_id=? LIMIT 1")
      .bind(scopeKey, groupId)
      .first();
    if (lockRow && lockRow.is_locked && !actorIsAdmin) {
      return jsonResponse(request, { error: "group is locked" }, 403);
    }

    const now = Date.now();
    const ins = await db
      .prepare(
        "INSERT INTO chat_messages(scope_key, group_id, sender_name, sender_phone, message_type, message_text, media_url, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(scopeKey, groupId, senderName, senderPhone, messageType, messageText, mediaUrl, now)
      .run();

    await sendFcmAll(
      "💬 New chat message",
      `${senderName}: ${messageText ? messageText.slice(0, 80) : "Media message"}`,
      scopeKey,
      env
    );

    return jsonResponse(request, { ok: true, id: ins.meta?.last_row_id || 0, createdAt: now });
  }

  if (path === "/chat/messages/delete" && request.method === "POST") {
    const data = await request.json().catch(() => ({}));
    const scopeKey = normalizeScopeKey(data.scopeKey, env);
    const messageId = parseInt(data.messageId || "0", 10) || 0;
    const phone = String(data.phone || "").trim();
    const authHeader = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const idToken = String(data.idToken || authHeader || "").trim();
    if (messageId <= 0) return jsonResponse(request, { error: "invalid messageId" }, 400);

    const row = await db
      .prepare("SELECT sender_phone FROM chat_messages WHERE id=? AND scope_key=?")
      .bind(messageId, scopeKey)
      .first();
    if (!row) return jsonResponse(request, { error: "message not found" }, 404);

    const senderPhone = String(row.sender_phone || "").trim();
    let actorIsAdmin = false;
    let isOwner = false;

    if (idToken) {
      const decoded = await verifyFirebaseIdToken(idToken, env);
      if (decoded) {
        actorIsAdmin = await isScopeAdmin(scopeKey, decoded.email, env);
        if (!actorIsAdmin) {
          const member = await db
            .prepare("SELECT phone, email, uid FROM chat_members WHERE scope_key=? AND phone=?")
            .bind(scopeKey, senderPhone)
            .first();
          if (member) {
            const mEmail = String(member.email || "").trim().toLowerCase();
            const mUid = String(member.uid || "").trim();
            if ((mEmail && mEmail === decoded.email) || (mUid && mUid === decoded.uid)) {
              isOwner = true;
            }
          } else if (senderPhone === phone) {
            isOwner = true;
          }
        }
      }
    } else if (senderPhone === phone) {
      isOwner = true;
    }

    if (!actorIsAdmin && !isOwner) return jsonResponse(request, { error: "not allowed" }, 403);

    await db.prepare("DELETE FROM chat_messages WHERE id=? AND scope_key=?").bind(messageId, scopeKey).run();
    await db.prepare("DELETE FROM chat_reactions WHERE message_id=? AND scope_key=?").bind(messageId, scopeKey).run();
    return jsonResponse(request, { ok: true });
  }

  if (path === "/chat/reactions" && request.method === "POST") {
    const data = await request.json().catch(() => ({}));
    const scopeKey = normalizeScopeKey(data.scopeKey, env);
    const groupId = String(data.groupId || "general").trim() || "general";
    const messageId = parseInt(data.messageId || "0", 10) || 0;
    const phone = String(data.phone || "").trim();
    const reaction = String(data.reaction || "").trim().slice(0, 8);
    if (messageId <= 0 || !phone || !reaction) return jsonResponse(request, { error: "invalid reaction payload" }, 400);

    await db
      .prepare(
        `INSERT INTO chat_reactions(scope_key, group_id, message_id, phone, reaction, created_at)
         VALUES(?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope_key, group_id, message_id, phone) DO UPDATE SET reaction=excluded.reaction, created_at=excluded.created_at`
      )
      .bind(scopeKey, groupId, messageId, phone, reaction, Date.now())
      .run();
    return jsonResponse(request, { ok: true });
  }

  if (path === "/chat/read" && request.method === "POST") {
    const data = await request.json().catch(() => ({}));
    const scopeKey = normalizeScopeKey(data.scopeKey, env);
    const groupId = String(data.groupId || "general").trim() || "general";
    const phone = String(data.phone || "").trim();
    const messageIds = Array.isArray(data.messageIds) ? data.messageIds : [];
    if (!phone) return jsonResponse(request, { error: "invalid read payload" }, 400);

    const now = Date.now();
    for (const mid of messageIds.slice(0, 200)) {
      const msgId = parseInt(mid, 10);
      if (msgId > 0) {
        await db
          .prepare("INSERT OR IGNORE INTO chat_reads(scope_key, group_id, message_id, phone, created_at) VALUES(?, ?, ?, ?, ?)")
          .bind(scopeKey, groupId, msgId, phone, now)
          .run();
      }
    }
    return jsonResponse(request, { ok: true });
  }

  if (path === "/chat/group-lock" && request.method === "POST") {
    const data = await request.json().catch(() => ({}));
    const scopeKey = normalizeScopeKey(data.scopeKey, env);
    const groupId = String(data.groupId || "general").trim() || "general";
    const isLocked = data.isLocked ? 1 : 0;
    const idToken = String(data.idToken || "").trim();
    const decoded = await verifyFirebaseIdToken(idToken, env);
    if (!decoded?.email || !(await isScopeAdmin(scopeKey, decoded.email, env))) {
      return jsonResponse(request, { error: "unauthorized" }, 403);
    }

    await db
      .prepare(
        `INSERT INTO chat_group_settings(scope_key, group_id, is_locked, updated_by, updated_at)
         VALUES(?, ?, ?, ?, ?)
         ON CONFLICT(scope_key, group_id) DO UPDATE SET is_locked=excluded.is_locked, updated_by=excluded.updated_by, updated_at=excluded.updated_at`
      )
      .bind(scopeKey, groupId, isLocked, decoded.email, Date.now())
      .run();
    return jsonResponse(request, { ok: true, isLocked: Boolean(isLocked) });
  }

  if (path === "/chat/members" && request.method === "GET") {
    const scopeKey = normalizeScopeKey(url.searchParams.get("scopeKey"), env);
    const idToken = String(url.searchParams.get("idToken") || "").trim();
    const perm = await getCallerPermission(request, { idToken }, scopeKey, env);
    if (!perm.allowed || (perm.tier !== "owner" && perm.tier !== "scope")) {
      return jsonResponse(request, { error: "admin only" }, 403);
    }
    const { results = [] } = await db
      .prepare("SELECT id, name, phone, email, uid, student_code, created_at FROM chat_members WHERE scope_key=? ORDER BY created_at DESC")
      .bind(scopeKey)
      .all();
    return jsonResponse(request, { members: results });
  }

  if (path === "/chat/group-state" && request.method === "GET") {
    const scopeKey = normalizeScopeKey(url.searchParams.get("scopeKey"), env);
    const groupId = String(url.searchParams.get("groupId") || "general").trim() || "general";
    const row = await db
      .prepare("SELECT is_locked, updated_by, updated_at FROM chat_group_settings WHERE scope_key=? AND group_id=? LIMIT 1")
      .bind(scopeKey, groupId)
      .first();
    const cnt = await db
      .prepare("SELECT COUNT(*) as c FROM chat_members WHERE scope_key=?")
      .bind(scopeKey)
      .first();
    return jsonResponse(request, {
      ok: true,
      isLocked: row ? Boolean(row.is_locked) : false,
      updatedBy: row ? row.updated_by : null,
      updatedAt: row ? row.updated_at : null,
      membersInScope: cnt ? Number(cnt.c) : 0,
    });
  }

  return jsonResponse(request, { error: "Not found" }, 404);
}

// ==========================================
// 6. Cron Trigger Watchers (D1 State)
// ==========================================
async function getWatcherState(db, key) {
  const row = await db.prepare("SELECT state_value FROM watcher_state WHERE state_key=?").bind(key).first();
  return row ? row.state_value : null;
}

async function setWatcherState(db, key, val) {
  await db
    .prepare(
      "INSERT INTO watcher_state(state_key, state_value, updated_at) VALUES(?, ?, ?) ON CONFLICT(state_key) DO UPDATE SET state_value=excluded.state_value, updated_at=excluded.updated_at"
    )
    .bind(key, String(val), Date.now())
    .run();
}

async function runScheduledWatchers(env) {
  const db = env.CHAT_DB;
  if (!db) return;
  const scopeKeys = await getAllScopeKeys(env);
  const nowMs = Date.now();

  // Cairo time (UTC+2)
  const cairoNow = new Date(nowMs + 2 * 3600 * 1000);
  const currentDay = cairoNow.getUTCDay(); // 0=Sunday
  const nowTotalMin = cairoNow.getUTCHours() * 60 + cairoNow.getUTCMinutes();
  const currentDateStr = cairoNow.toISOString().slice(0, 10);
  const currentHHMM = `${String(cairoNow.getUTCHours()).padStart(2, "0")}:${String(cairoNow.getUTCMinutes()).padStart(2, "0")}`;

  for (const scopeKey of scopeKeys) {
    const rtdb = await getDatabase(scopeKey, env);

    // 1. Poll Watcher
    const poll = rtdb.activePoll;
    if (poll && !poll.ended) {
      const pollId = String(poll.question || "") + String(poll.endsAt || 0);
      const remaining = (poll.endsAt || 0) - nowMs;
      const stateKey = `poll:${scopeKey}`;
      const prev = await getWatcherState(db, stateKey);
      if (prev === null) {
        await setWatcherState(db, stateKey, pollId);
      } else if (prev !== pollId && remaining > 0) {
        await sendFcmAll("🗳️ New Poll — Vote Now!", poll.question || "A new poll is waiting for your vote", scopeKey, env);
        await setWatcherState(db, stateKey, pollId);
      }
    }

    // 2. Quick Links Watcher
    const links = Array.isArray(rtdb.quickLinks) ? rtdb.quickLinks : [];
    const qlKey = `quicklinks:${scopeKey}`;
    const prevQl = await getWatcherState(db, qlKey);
    if (prevQl === null) {
      await setWatcherState(db, qlKey, links.length);
    } else if (links.length > parseInt(prevQl, 10)) {
      const newest = links[links.length - 1] || {};
      await sendFcmAll("🔗 New Link Added", newest.title || "A new link is now available", scopeKey, env);
      await setWatcherState(db, qlKey, links.length);
    } else if (links.length !== parseInt(prevQl, 10)) {
      await setWatcherState(db, qlKey, links.length);
    }

    // 3. Notifications (recentUpdates) Watcher
    const updates = Array.isArray(rtdb.recentUpdates) ? rtdb.recentUpdates : [];
    if (updates.length > 0) {
      const newest = updates[0];
      const ts = Number(newest.timestamp || 0);
      const notifKey = `notif:${scopeKey}`;
      const prevNotif = await getWatcherState(db, notifKey);
      if (prevNotif === null) {
        await setWatcherState(db, notifKey, ts || nowMs);
      } else if (ts > Number(prevNotif)) {
        await sendFcmAll(
          `📢 ${newest.doctor || ""} — ${newest.subject || ""}`,
          newest.message || "اشعار جديد",
          scopeKey,
          env
        );
        await setWatcherState(db, notifKey, ts);
      }
    }

    // 4. Broadcast Watcher
    const broadcast = rtdb.generalBroadcast || {};
    const bcKey = `broadcast:${scopeKey}`;
    const bcTs = Number(broadcast.timestamp || 0);
    const prevBc = await getWatcherState(db, bcKey);
    if (prevBc === null) {
      await setWatcherState(db, bcKey, bcTs);
    } else if (broadcast.active && bcTs > Number(prevBc)) {
      await sendFcmAll(`📣 ${broadcast.title || "اعلان جديد"}`, broadcast.body || "", scopeKey, env);
      await setWatcherState(db, bcKey, bcTs);
    }

    // 5. Schedules Watcher
    const schedules = Array.isArray(rtdb.schedules) ? rtdb.schedules : [];
    let schedChanged = false;
    for (const sched of schedules) {
      if (!sched.active || sched.day !== currentDay || !sched.time) continue;
      const [h, m] = String(sched.time).split(":").map(Number);
      if (Number.isNaN(h) || Number.isNaN(m)) continue;
      if (Math.abs(nowTotalMin - (h * 60 + m)) > 2) continue;

      const lastTrig = Number(sched.lastTriggered || 0);
      if (lastTrig && (nowMs - lastTrig < 10 * 60 * 1000)) continue;

      await sendFcmAll(
        `🔔 Reminder — ${sched.doctor || ""} (${sched.subject || ""})`,
        sched.message || "",
        scopeKey,
        env
      );
      sched.lastTriggered = nowMs;
      schedChanged = true;
    }

    if (schedChanged) {
      rtdb.schedules = schedules;
      await fetch(`${scopedDbBase(scopeKey, env)}/.json`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: JSON.stringify(rtdb) }),
      }).catch(() => { });
    }
  }
}

// ==========================================
// 7. Server-Side Email OTP Helpers
// ==========================================
async function ensureOtpTable(db) {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS otp_codes (
      email TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`
  ).run();
}

function generateSixDigitOtp() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

async function sendOtpEmailServerSide(toEmail, code, env) {
  const subject = "ORVIX EDU - University Email Verification Code";
  const textBody = `Your ORVIX EDU verification code is: ${code}\n\nThis code expires in 10 minutes. Do not share it with anyone.`;
  const htmlBody = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#0b1220;color:#f8fafc;border-radius:12px;"><h2 style="color:#93c5fd;margin-top:0;">ORVIX EDU</h2><p>Your Faculty of Engineering - Shoubra verification code is:</p><div style="font-size:32px;font-weight:800;letter-spacing:8px;color:#ffffff;background:#111a2e;padding:16px;text-align:center;border-radius:8px;margin:16px 0;">${code}</div><p style="color:#94a3b8;font-size:12px;">This code expires in 10 minutes.</p></div>`;

  // 0. Mailjet Send API v3.1 if configured
  if (env.MAILJET_API_KEY && env.MAILJET_SECRET_KEY) {
    const basicAuth = btoa(`${env.MAILJET_API_KEY}:${env.MAILJET_SECRET_KEY}`);
    const resp = await fetch("https://api.mailjet.com/v3.1/send", {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        Messages: [
          {
            From: { Email: "vikingrise060@gmail.com", Name: "ORVIX EDU" },
            To: [{ Email: toEmail }],
            Subject: subject,
            TextPart: textBody,
            HTMLPart: htmlBody,
          },
        ],
      }),
    });
    if (resp.ok) return { ok: true, provider: "mailjet" };
  }

  // 1. Resend API if configured
  if (env.RESEND_API_KEY) {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.OTP_FROM_EMAIL || "ORVIX EDU <onboarding@resend.dev>",
        to: [toEmail],
        subject,
        html: htmlBody,
        text: textBody,
      }),
    });
    if (resp.ok) return { ok: true, provider: "resend" };
  }

  // 2. Brevo API if configured
  if (env.BREVO_API_KEY) {
    const resp = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": env.BREVO_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sender: { name: "ORVIX EDU", email: env.OTP_FROM_EMAIL || "noreply@orvix.edu" },
        to: [{ email: toEmail }],
        subject,
        htmlContent: htmlBody,
        textContent: textBody,
      }),
    });
    if (resp.ok) return { ok: true, provider: "brevo" };
  }

  // 3. Custom Webhook (e.g. Google Apps Script / Power Automate relay) if configured
  if (env.OTP_WEBHOOK_URL) {
    const resp = await fetch(env.OTP_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: toEmail, subject, text: textBody, html: htmlBody, code }),
    });
    if (resp.ok) return { ok: true, provider: "webhook" };
  }

  // 4. Gmail API via existing Google OAuth refresh token (if gmail.send scope is granted)
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN) {
    try {
      const accessToken = await getDriveAccessToken(env);
      const rawMime = [
        `To: ${toEmail}`,
        `Subject: ${subject}`,
        "MIME-Version: 1.0",
        'Content-Type: text/html; charset="UTF-8"',
        "",
        htmlBody,
      ].join("\r\n");
      const encoded = btoa(unescape(encodeURIComponent(rawMime)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      const gResp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw: encoded }),
      });
      if (gResp.ok) return { ok: true, provider: "gmail" };
    } catch { }
  }

  return { ok: false, error: "Email delivery service is not configured on the server" };
}

function isValidEnglishName(name) {
  const s = String(name || "").trim();
  if (!s) return false;
  if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(s)) return false;
  return /^[A-Za-z][A-Za-z\s.'-]{1,}$/.test(s) && (s.match(/[A-Za-z]/g) || []).length >= 2;
}

async function handleAuthRegister(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "").trim();
  const name = String(body.name || "").trim();
  if (!isValidEnglishName(name)) {
    return jsonResponse(request, { ok: false, error: "Please write your name in English (Latin) letters only." }, 400);
  }
  if (!isOwnerEmail(email) && !/^[^@\s]+@feng\.bu\.edu\.eg$/i.test(email)) {
    return jsonResponse(request, { ok: false, error: "Valid @feng.bu.edu.eg email is required." }, 400);
  }
  if (password.length < 6) {
    return jsonResponse(request, { ok: false, error: "Password must be at least 6 characters." }, 400);
  }

  const username = String(body.username || email.split("@")[0]).trim();
  const safeUser = username.replace(/\./g, "_");
  const scope = body.scope && typeof body.scope === "object" ? body.scope : null;
  const scopeKey = String(body.scopeKey || (scope ? `${scope.department || "ميكانيكا"}__${scope.year || "second"}__${scope.term || "term2"}` : env.DEFAULT_SCOPE_KEY || "ميكانيكا__second__term2")).trim();
  const now = Date.now();
  const userRecord = {
    name,
    username,
    email,
    phone: String(body.phone || "").trim(),
    password,
    gender: String(body.gender || "male").trim(),
    accountType: body.accountType === "teacher" ? "teacher" : "student",
    department: String(body.department || "").trim(),
    program: String(body.program || "").trim(),
    year: String(body.year || "").trim(),
    photo: String(body.photo || ""),
    role: isOwnerEmail(email) ? "admin" : String(body.role || ""),
    verified: true,
    scopeKey,
    scope,
    registeredAt: now,
    lastActive: now,
  };

  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const dbToken = await getRtdbAccessToken(env);
  const putResp = await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(userRecord),
  });
  if (!putResp.ok) {
    const errTxt = await putResp.text();
    return jsonResponse(request, { ok: false, error: `Failed to save user: ${errTxt}` }, 500);
  }
  return jsonResponse(request, { ok: true, user: userRecord });
}

async function handleAuthLogin(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "").trim();
  if (!isOwnerEmail(email) && !/^[^@\s]+@feng\.bu\.edu\.eg$/i.test(email)) {
    return jsonResponse(request, { ok: false, error: "Please enter a valid @feng.bu.edu.eg email." }, 400);
  }
  if (!password) {
    return jsonResponse(request, { ok: false, error: "Please enter your password." }, 400);
  }
  const username = email.split("@")[0];
  const safeUser = username.replace(/\./g, "_");
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const dbToken = await getRtdbAccessToken(env);
  const resp = await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json?access_token=${encodeURIComponent(dbToken)}`);
  let student = resp.ok ? await resp.json() : null;

  if (isOwnerEmail(email)) {
    if (student && typeof student === "object") {
      if (student.password && String(student.password) !== password) {
        return jsonResponse(request, { ok: false, error: "Invalid email or password." }, 401);
      }
      if (!student.password) {
        student.password = password;
      }
      student.lastActive = Date.now();
      await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json?access_token=${encodeURIComponent(dbToken)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: student.password, lastActive: student.lastActive }),
      });
    } else {
      student = {
        name: username,
        username,
        email,
        phone: "",
        password,
        gender: "male",
        accountType: "student",
        department: "",
        program: "",
        year: "",
        photo: "",
        role: "admin",
        verified: true,
        scopeKey: env.DEFAULT_SCOPE_KEY || "ميكانيكا__second__term2",
        registeredAt: Date.now(),
        lastActive: Date.now(),
      };
      await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json?access_token=${encodeURIComponent(dbToken)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(student),
      });
    }
    return jsonResponse(request, { ok: true, user: student });
  }

  if (!student || typeof student !== "object" || String(student.password || "") !== password) {
    return jsonResponse(request, { ok: false, error: "Invalid email or password." }, 401);
  }
  const lastActive = Date.now();
  student.lastActive = lastActive;
  await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lastActive }),
  }).catch(() => { });
  return jsonResponse(request, { ok: true, user: student });
}

async function handleAuthUpdateProfile(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "").trim();
  const ok = await verifyOrvixStudentIdentity(email, password, env);
  if (!ok) {
    return jsonResponse(request, { ok: false, error: "Authentication failed." }, 403);
  }
  const updates = body.updates && typeof body.updates === "object" ? { ...body.updates } : {};
  if (updates.name !== undefined && !isValidEnglishName(updates.name)) {
    return jsonResponse(request, { ok: false, error: "Please write your name in English (Latin) letters only." }, 400);
  }
  delete updates.role;
  delete updates.verified;
  updates.lastActive = Date.now();

  const username = email.split("@")[0];
  const safeUser = username.replace(/\./g, "_");
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const dbToken = await getRtdbAccessToken(env);
  const patchResp = await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });
  if (!patchResp.ok) {
    return jsonResponse(request, { ok: false, error: "Failed to update profile." }, 500);
  }
  const getResp = await fetch(`${base}/orvix_students/${encodeURIComponent(safeUser)}.json?access_token=${encodeURIComponent(dbToken)}`);
  const updated = getResp.ok ? await getResp.json() : updates;
  return jsonResponse(request, { ok: true, user: updated });
}

async function handleAppVersionGet(request, env) {
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const dbToken = await getRtdbAccessToken(env);
  const resp = await fetch(`${base}/app_meta/latest_version.json?access_token=${encodeURIComponent(dbToken)}`);
  const data = resp.ok ? await resp.json() : null;
  if (!data || typeof data !== "object") {
    return jsonResponse(request, {
      ok: true,
      versionCode: 1,
      versionName: "1.0.0",
      downloadUrl: "https://github.com/peacemaker3050-ux/ORVIX-EDU/releases/latest/download/app-release.apk",
      releaseNotes: "",
    });
  }
  return jsonResponse(request, { ok: true, ...data });
}

async function handlePublishUpdate(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const perm = await getCallerPermission(request, body, scopeKey, env);
  if (!perm.allowed || perm.tier !== "owner") {
    return jsonResponse(request, { ok: false, error: "Owner permission required" }, 403);
  }
  const versionCode = Number(body.versionCode || 1);
  const versionName = String(body.versionName || "1.0.0").trim();
  const downloadUrl = String(body.downloadUrl || "https://github.com/peacemaker3050-ux/ORVIX-EDU/releases/latest/download/app-release.apk").trim();
  const releaseNotes = String(body.releaseNotes || "").trim();
  const payload = { versionCode, versionName, downloadUrl, releaseNotes, publishedAt: Date.now() };

  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const dbToken = await getRtdbAccessToken(env);
  const putResp = await fetch(`${base}/app_meta/latest_version.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!putResp.ok) {
    return jsonResponse(request, { ok: false, error: "Failed to save version marker" }, 500);
  }

  let totalSent = 0;
  if (body.notify !== false) {
    const scopes = await getAllScopeKeys(env);
    for (const sk of scopes) {
      const r = await sendFcmAll(
        `🚀 Update Available — ORVIX EDU v${versionName}`,
        releaseNotes || "A mandatory update is available. Tap to download the latest version.",
        sk,
        env,
        { type: "app_update", versionCode, versionName, downloadUrl }
      );
      totalSent += Number(r?.success || 0);
    }
  }
  return jsonResponse(request, { ok: true, ...payload, totalNotified: totalSent });
}

async function handleAdminUsers(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const perm = await getCallerPermission(request, body, scopeKey, env);
  if (!perm.allowed || (perm.tier !== "owner" && perm.tier !== "scope")) {
    return jsonResponse(request, { ok: false, error: "Owner or scope admin permission required" }, 403);
  }
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const dbToken = await getRtdbAccessToken(env);
  const qAuth = `?access_token=${encodeURIComponent(dbToken)}`;

  const [stuResp, scopesResp] = await Promise.all([
    fetch(`${base}/orvix_students.json${qAuth}`),
    fetch(`${base}/scopes.json?shallow=true&access_token=${encodeURIComponent(dbToken)}`),
  ]);
  const studentsRaw = stuResp.ok ? ((await stuResp.json()) || {}) : {};
  const scopesShallow = scopesResp.ok ? ((await scopesResp.json()) || {}) : {};
  const allScopeKeys = new Set(Object.keys(scopesShallow));

  const grouped = {};
  for (const sk of allScopeKeys) {
    grouped[sk] = [];
  }

  for (const [id, rawUser] of Object.entries(studentsRaw)) {
    if (!rawUser || typeof rawUser !== "object") continue;
    const safeUser = { ...rawUser, id };
    delete safeUser.password;
    let sk = String(safeUser.scopeKey || "").trim();
    if (!sk && safeUser.scope && typeof safeUser.scope === "object") {
      sk = `${safeUser.scope.department || "ميكانيكا"}__${safeUser.scope.year || "second"}__${safeUser.scope.term || "term2"}`;
    }
    if (!sk) sk = "unassigned";
    if (!grouped[sk]) grouped[sk] = [];
    grouped[sk].push(safeUser);
  }

  const scopesOut = [];
  for (const [sk, users] of Object.entries(grouped)) {
    const displayName = sk === "unassigned" ? "Unassigned" : await formatScopeDriveName(sk, env);
    scopesOut.push({
      scopeKey: sk,
      displayName,
      count: users.length,
      users,
    });
  }
  return jsonResponse(request, { ok: true, totalCount: Object.keys(studentsRaw).length, scopes: scopesOut });
}

async function handleSendOtp(request, env) {
  const data = await request.json().catch(() => ({}));
  const email = String(data.email || "").trim().toLowerCase();
  if (!isOwnerEmail(email) && !/^[^@\s]+@feng\.bu\.edu\.eg$/i.test(email)) {
    return jsonResponse(request, { ok: false, error: "Valid @feng.bu.edu.eg email is required" }, 400);
  }
  const db = env.CHAT_DB;
  if (!db) return jsonResponse(request, { ok: false, error: "Database unavailable" }, 500);
  await ensureOtpTable(db);

  const code = generateSixDigitOtp();
  const now = Date.now();
  const expiresAt = now + 10 * 60 * 1000;

  await db.prepare(
    `INSERT INTO otp_codes(email, code, expires_at, attempts, created_at)
     VALUES(?, ?, ?, 0, ?)
     ON CONFLICT(email) DO UPDATE SET code=excluded.code, expires_at=excluded.expires_at, attempts=0, created_at=excluded.created_at`
  ).bind(email, code, expiresAt, now).run();

  const mailRes = await sendOtpEmailServerSide(email, code, env);
  if (!mailRes.ok) {
    return jsonResponse(request, { ok: false, error: mailRes.error }, 503);
  }
  // Never return the OTP in the response
  return jsonResponse(request, { ok: true, message: "Verification code sent to your university email." });
}

async function handleVerifyOtp(request, env) {
  const data = await request.json().catch(() => ({}));
  const email = String(data.email || "").trim().toLowerCase();
  const code = String(data.code || "").replace(/\s+/g, "").trim();
  if (!email || !code) {
    return jsonResponse(request, { ok: false, error: "Email and code are required" }, 400);
  }
  const db = env.CHAT_DB;
  if (!db) return jsonResponse(request, { ok: false, error: "Database unavailable" }, 500);
  await ensureOtpTable(db);

  const row = await db.prepare("SELECT code, expires_at, attempts FROM otp_codes WHERE email=?").bind(email).first();
  if (!row) {
    return jsonResponse(request, { ok: false, error: "No verification code found. Please request a new code." }, 400);
  }
  if (Date.now() > Number(row.expires_at)) {
    await db.prepare("DELETE FROM otp_codes WHERE email=?").bind(email).run();
    return jsonResponse(request, { ok: false, error: "Verification code expired. Please request a new code." }, 400);
  }
  if (Number(row.attempts) >= 5) {
    await db.prepare("DELETE FROM otp_codes WHERE email=?").bind(email).run();
    return jsonResponse(request, { ok: false, error: "Too many attempts. Please request a new code." }, 429);
  }
  if (String(row.code) !== code) {
    await db.prepare("UPDATE otp_codes SET attempts = attempts + 1 WHERE email=?").bind(email).run();
    return jsonResponse(request, { ok: false, error: "Incorrect verification code." }, 400);
  }

  await db.prepare("DELETE FROM otp_codes WHERE email=?").bind(email).run();
  return jsonResponse(request, { ok: true, verified: true });
}

// ==========================================
// 8. Worker Entrypoint
// ==========================================
async function listDriveTree(accessToken, folderId, depth = 0) {
  if (depth > 6) return [];
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const resp = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,webViewLink)&pageSize=50`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await resp.json();
  const files = Array.isArray(data.files) ? data.files : [];
  const out = [];
  for (const f of files) {
    if (f.mimeType === "application/vnd.google-apps.folder") {
      const children = await listDriveTree(accessToken, f.id, depth + 1);
      out.push({ id: f.id, name: f.name, type: "folder", children });
    } else {
      out.push({ id: f.id, name: f.name, type: "file", link: f.webViewLink || "" });
    }
  }
  return out;
}

async function handleAdminCleanupScopes(request, env) {
  const body = await request.json().catch(() => ({}));
  const perm = await getCallerPermission(request, body, normalizeScopeKey(body.scopeKey, env), env);
  if (!perm.allowed || perm.tier !== "owner") {
    return jsonResponse(request, { error: "Owner permission required" }, 403);
  }
  const dbToken = await getRtdbAccessToken(env);
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const deleted = [];
  const cleared = [];
  for (const sk of (Array.isArray(body.deleteScopes) ? body.deleteScopes : [])) {
    const cleanSk = String(sk || "").trim();
    if (!cleanSk) continue;
    const r = await fetch(`${base}/scopes/${encodeURIComponent(cleanSk)}.json?access_token=${encodeURIComponent(dbToken)}`, { method: "DELETE" });
    if (r.ok) deleted.push(cleanSk);
  }
  for (const sk of (Array.isArray(body.clearDatabaseScopes) ? body.clearDatabaseScopes : [])) {
    const cleanSk = String(sk || "").trim();
    if (!cleanSk) continue;
    const rtdb = await getDatabase(cleanSk, env);
    rtdb.database = {};
    const r = await fetch(`${base}/scopes/${encodeURIComponent(cleanSk)}.json?access_token=${encodeURIComponent(dbToken)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: JSON.stringify(rtdb) }),
    });
    if (r.ok) cleared.push(cleanSk);
  }
  return jsonResponse(request, { ok: true, deleted, cleared });
}

async function handleVotePoll(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const optionIndex = Number(body.optionIndex);
  if (!Number.isInteger(optionIndex) || optionIndex < 0) {
    return jsonResponse(request, { error: "Invalid optionIndex" }, 400);
  }
  const rtdb = await getDatabase(scopeKey, env);
  const poll = rtdb.activePoll;
  if (!poll || poll.ended || (poll.endsAt && Date.now() >= poll.endsAt)) {
    return jsonResponse(request, { error: "Poll is not active" }, 400);
  }
  if (!Array.isArray(poll.options) || !poll.options[optionIndex]) {
    return jsonResponse(request, { error: "Option not found" }, 400);
  }
  poll.options[optionIndex].votes = (Number(poll.options[optionIndex].votes) || 0) + 1;
  rtdb.activePoll = poll;
  const dbToken = await getRtdbAccessToken(env);
  const patchResp = await fetch(`${scopedDbBase(scopeKey, env)}/.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: JSON.stringify(rtdb) }),
  });
  if (!patchResp.ok) {
    return jsonResponse(request, { error: "Failed to save vote" }, 500);
  }
  return jsonResponse(request, { ok: true, activePoll: poll });
}

// ==========================================
// 9. WhatsApp Cloud API Staff Bot & App Manager
// ==========================================
const WA_SYSTEM_PROMPT =
  "You are the ORVIX EDU WhatsApp manager for staff of the Faculty of Engineering, Shoubra (Benha University). Bound admins manage the app's study material through you: uploads, corrections, results files, broadcasts and statistics. The owner also appoints and removes admins through you. Reply in Egyptian Arabic, 1-3 short sentences, no emojis. When asked for structured output, return valid JSON only. You never claim an action you did not execute.";

function getOwnerWaId(env) {
  return String(env.OWNER_WA_ID || "201004683862").replace(/\D+/g, "");
}

function isOwnerWa(waId, env) {
  const norm = String(waId || "").replace(/\D+/g, "");
  return Boolean(norm && norm === getOwnerWaId(env));
}

function normalizeWaPhone(raw) {
  let d = String(raw || "").replace(/\D+/g, "");
  if (d.startsWith("01") && d.length === 11) d = "2" + d;
  if (d.startsWith("00")) d = d.slice(2);
  return d;
}

async function ensureWaTables(db) {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_bindings (
      wa_id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      scope_key TEXT,
      subject_name TEXT,
      doctor_name TEXT,
      pending_scope_key TEXT,
      updated_at INTEGER NOT NULL
    )`
  ).run();
  await db.prepare("ALTER TABLE wa_bindings ADD COLUMN subject_name TEXT").run().catch(() => { });
  await db.prepare("ALTER TABLE wa_bindings ADD COLUMN doctor_name TEXT").run().catch(() => { });
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_bindings_v2 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wa_id TEXT NOT NULL,
      role TEXT NOT NULL,
      scope_key TEXT,
      subject_name TEXT,
      doctor_name TEXT,
      notified INTEGER DEFAULT 1,
      updated_at INTEGER NOT NULL
    )`
  ).run();
  await db.prepare(
    `INSERT INTO wa_bindings_v2(wa_id, role, scope_key, subject_name, doctor_name, notified, updated_at)
     SELECT b.wa_id, b.role, b.scope_key, b.subject_name, b.doctor_name, 1, b.updated_at
     FROM wa_bindings b
     WHERE NOT EXISTS (SELECT 1 FROM wa_bindings_v2 v WHERE v.wa_id = b.wa_id)`
  ).run().catch(() => { });
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_pending_files (
      wa_id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL,
      mime_type TEXT,
      original_name TEXT,
      file_ext TEXT,
      scope_key TEXT,
      created_at INTEGER NOT NULL
    )`
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_pending_broadcasts (
      wa_id TEXT PRIMARY KEY,
      scope_key TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_pending_actions (
      wa_id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_bot_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      drive_file_id TEXT NOT NULL,
      drive_parent_id TEXT,
      scope_key TEXT NOT NULL,
      subject_name TEXT NOT NULL,
      doctor_name TEXT NOT NULL,
      section_kind TEXT NOT NULL,
      folder_name TEXT NOT NULL,
      file_name TEXT NOT NULL,
      description TEXT,
      uploader_wa_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`
  ).run();
  await db.prepare("ALTER TABLE wa_bot_files ADD COLUMN deleted_at INTEGER").run().catch(() => { });
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_user_state (
      wa_id TEXT PRIMARY KEY,
      current_scope_key TEXT,
      default_scope_key TEXT,
      updated_at INTEGER NOT NULL
    )`
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS wa_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wa_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT,
      params TEXT,
      ts INTEGER NOT NULL
    )`
  ).run();
}

async function waLogAudit(db, waId, action, target, params) {
  try {
    await db
      .prepare("INSERT INTO wa_audit_log(wa_id, action, target, params, ts) VALUES(?, ?, ?, ?, ?)")
      .bind(String(waId || ""), String(action || ""), String(target || ""), JSON.stringify(params || {}), Date.now())
      .run();
  } catch (err) {
    console.error("WA audit log error:", err?.message || err);
  }
}

async function waSendReply(to, text, env) {
  const token = String(env.WHATSAPP_TOKEN || "").trim();
  const phoneNumberId = String(env.PHONE_NUMBER_ID || "1480624138475415").trim();
  if (!token || !to) {
    console.error("WA send skipped: missing WHATSAPP_TOKEN or recipient");
    return false;
  }
  const cleanText = String(text || "").trim().slice(0, 4000);
  if (!cleanText) return false;
  try {
    const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: String(to),
        type: "text",
        text: { body: cleanText },
      }),
    });
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => "");
      console.error("WA send error:", resp.status, errTxt.slice(0, 300));
      return false;
    }
    return true;
  } catch (err) {
    console.error("WA send exception:", err?.message || err);
    return false;
  }
}

function waTruncateTitle(str, maxLen) {
  const s = String(str || "").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(1, maxLen - 1)).trim() + "…";
}

async function waSendInteractive({ to, bodyText, options, env, trace = null, buttonLabel = "اختر" }) {
  const opts = Array.isArray(options) ? options.filter((o) => o && o.id && o.title) : [];
  if (opts.length === 0) return false;
  const cleanBody = String(bodyText || "اختر من القائمة:").trim().slice(0, 1024);
  const interactive = opts.length <= 3
    ? {
      type: "button",
      body: { text: cleanBody },
      action: {
        buttons: opts.map((o) => ({
          type: "reply",
          reply: { id: String(o.id).slice(0, 256), title: waTruncateTitle(o.title, 20) },
        })),
      },
    }
    : {
      type: "list",
      body: { text: cleanBody },
      action: {
        button: waTruncateTitle(buttonLabel, 20),
        sections: [
          {
            title: "الخيارات المتاحة",
            rows: opts.slice(0, 10).map((o) => ({
              id: String(o.id).slice(0, 200),
              title: waTruncateTitle(o.title, 24),
            })),
          },
        ],
      },
    };
  const payload = {
    messaging_product: "whatsapp",
    to: String(to),
    type: "interactive",
    interactive,
  };
  if (trace) trace.push({ waId: to, status: "interactive_sent", payload });
  const token = String(env.WHATSAPP_TOKEN || "").trim();
  const phoneNumberId = String(env.PHONE_NUMBER_ID || "1480624138475415").trim();
  if (!token || !to) return false;
  try {
    const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => "");
      console.error("WA interactive error:", resp.status, errTxt.slice(0, 300));
      return false;
    }
    return true;
  } catch (err) {
    console.error("WA interactive exception:", err?.message || err);
    return false;
  }
}

async function waCallGemini(parts, env, jsonMode = false) {
  const geminiKey = String(env.GEMINI_API_KEY || "").trim();
  const groqKey = String(env.GROQ_API_KEY || "").trim();
  if (!geminiKey && !groqKey) throw new Error("GEMINI_API_KEY and GROQ_API_KEY missing");
  const models = ["gemini-2.5-flash", "gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-flash-latest"];
  let raw = "";
  let data = {};
  let ok = false;
  if (geminiKey) {
    for (const model of models) {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": geminiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: WA_SYSTEM_PROMPT }] },
            contents: [{ role: "user", parts }],
            generationConfig: jsonMode
              ? { temperature: 0.1, responseMimeType: "application/json" }
              : { temperature: 0.1 },
          }),
          signal: AbortSignal.timeout(15000),
        }
      );
      raw = await resp.text();
      data = {};
      try { data = JSON.parse(raw); } catch { }
      if (resp.ok) { ok = true; break; }
      console.error(`WA Gemini ${model} HTTP ${resp.status}:`, raw.slice(0, 200));
      if (resp.status !== 404 && resp.status !== 429 && resp.status !== 503) break;
    }
  }
  const hasAudioPart = Array.isArray(parts) && parts.some((p) => p && p.inline_data);
  if (!ok && groqKey && !hasAudioPart) {
    const userText = (Array.isArray(parts) ? parts : []).map((p) => p?.text || "").filter(Boolean).join("\n");
    const groqModels = [GROQ_CHAT_MODEL, "llama-3.3-70b-versatile", "llama-3.1-8b-instant"].filter((v, i, a) => v && a.indexOf(v) === i);
    for (const gm of groqModels) {
      const gResp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${groqKey}`,
          "Content-Type": "application/json",
          "User-Agent": "ORVIX-EDU-Worker/1.0",
          Accept: "application/json",
        },
        body: JSON.stringify({
          model: gm,
          messages: [
            { role: "system", content: WA_SYSTEM_PROMPT },
            { role: "user", content: userText },
          ],
          temperature: 0.1,
          ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
        }),
        signal: AbortSignal.timeout(15000),
      });
      const gRaw = await gResp.text();
      let gData = {};
      try { gData = JSON.parse(gRaw); } catch { }
      if (gResp.ok) {
        const gText = String(gData?.choices?.[0]?.message?.content || "").trim();
        if (!jsonMode) return gText;
        const cleanedG = gText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
        return JSON.parse(cleanedG);
      }
      console.error(`WA Groq fallback (${gm}) HTTP ${gResp.status}:`, gRaw.slice(0, 200));
      if (gResp.status !== 429 && gResp.status !== 404 && gResp.status !== 503) break;
    }
  }
  if (!ok) {
    throw new Error(data?.error?.message || `Gemini failed: ${raw.slice(0, 200)}`);
  }
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
  if (!jsonMode) return text;
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  return JSON.parse(cleaned);
}

async function waFetchMediaBytes(mediaId, env) {
  const token = String(env.WHATSAPP_TOKEN || "").trim();
  if (!token) throw new Error("WHATSAPP_TOKEN missing");
  const metaResp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const meta = await metaResp.json().catch(() => ({}));
  if (!metaResp.ok || !meta.url) {
    throw new Error(meta?.error?.message || `Failed to fetch media URL (${metaResp.status})`);
  }
  const fileResp = await fetch(meta.url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!fileResp.ok) {
    throw new Error(`Failed to download media bytes (${fileResp.status})`);
  }
  const bytes = await fileResp.arrayBuffer();
  return { bytes, mimeType: meta.mime_type || fileResp.headers.get("Content-Type") || "application/octet-stream" };
}

function waGetExtension(originalName, mimeType) {
  const m = String(originalName || "").match(/\.([A-Za-z0-9]{1,8})$/);
  if (m) return m[1].toLowerCase();
  const mt = String(mimeType || "").split(";")[0].trim().toLowerCase();
  const map = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "text/plain": "txt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "application/vnd.ms-powerpoint": "ppt",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/msword": "doc",
  };
  return map[mt] || "bin";
}

function waSectionMeta(sectionKind) {
  if (sectionKind === "sheet") return { folderName: "Sheets", prefix: "Sheet", arName: "الشيتات" };
  if (sectionKind === "section") return { folderName: "Sections", prefix: "Section", arName: "السكاشن" };
  if (sectionKind === "results") return { folderName: "Results", prefix: "Results", arName: "الدرجات" };
  return { folderName: "Lectures", prefix: "Lecture", arName: "المحاضرات" };
}

function waGetDeptOfScope(scopeKey) {
  const first = String(scopeKey || "").split("__")[0].trim().toLowerCase();
  const map = {
    prep: "إعدادي",
    "اعدادي": "إعدادي",
    "إعدادي": "إعدادي",
    mechanical: "ميكانيكا",
    "ميكانيكا": "ميكانيكا",
    electrical: "كهرباء",
    "كهرباء": "كهرباء",
    communications: "اتصالات",
    "اتصالات": "اتصالات",
    civil: "مدني",
    "مدني": "مدني",
    arch: "عمارة",
    architecture: "عمارة",
    "عمارة": "عمارة",
  };
  return map[first] || first || "عام";
}

function waScopeArabicName(scopeKey) {
  const raw = String(scopeKey || "").trim();
  if (!raw) return "القسم العام";
  const parts = raw.split("__").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return raw.replace(/_/g, " ");
  const dept = waGetDeptOfScope(raw);
  const yRaw = parts[1].toLowerCase();
  const yearMap = {
    prep: "إعدادي",
    "0": "إعدادي",
    "إعدادي": "إعدادي",
    "اعدادي": "إعدادي",
    first: "أولى",
    "1": "أولى",
    "1st": "أولى",
    "أولى": "أولى",
    second: "تانية",
    "2": "تانية",
    "2nd": "تانية",
    "تانية": "تانية",
    third: "تالتة",
    "3": "تالتة",
    "3rd": "تالتة",
    "تالتة": "تالتة",
    third_production: "تالتة إنتاج",
    third_power: "تالتة باور",
    third_mechatronics: "تالتة ميكاترونيكس",
    fourth: "رابعة",
    "4": "رابعة",
    "4th": "رابعة",
    "رابعة": "رابعة",
    fourth_production: "رابعة إنتاج",
    fourth_power: "رابعة باور",
    fourth_mechatronics: "رابعة ميكاترونيكس",
  };
  const termMap = {
    term1: "ت١",
    "1": "ت١",
    first: "ت١",
    term2: "ت٢",
    "2": "ت٢",
    second: "ت٢",
    summer: "صيفي",
  };
  const year = yearMap[yRaw] || parts[1];
  const term = parts[2] ? (termMap[parts[2].toLowerCase()] || parts[2]) : "";
  if (yRaw === "prep" || dept === "إعدادي") return term ? `إعدادي - ${term}` : "إعدادي";
  if (yRaw.includes("_")) return term ? `${year} - ${term}` : year;
  return term ? `${year} ${dept} - ${term}` : `${year} ${dept}`;
}

function waFolderArabicName(folderName) {
  const k = String(folderName || "").trim().toLowerCase();
  if (k === "lectures" || k === "lecture") return "المحاضرات";
  if (k === "sheets" || k === "sheet") return "الشيتات";
  if (k === "sections" || k === "section") return "السكاشن";
  if (k === "results" || k === "result") return "الدرجات";
  return folderName;
}

function waCountAndNextNumber(dbObj, subjectName, sectionKind) {
  const { folderName, prefix } = waSectionMeta(sectionKind);
  let maxNum = 0;
  let folderCount = 0;
  const subObj = subjectName && dbObj && dbObj[subjectName] ? dbObj[subjectName] : null;
  const doctors = subObj && Array.isArray(subObj.doctors) ? subObj.doctors : [];
  const prefixRe = new RegExp(`^${prefix}\\s+(\\d+)`, "i");

  const walk = (nodes, inTargetFolder) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (node.type === "folder") {
        const isMatchFolder = inTargetFolder || String(node.name || "").trim().toLowerCase() === folderName.toLowerCase();
        walk(node.children || [], isMatchFolder);
      } else {
        const nm = String(node.name || "").trim();
        const m = nm.match(prefixRe);
        if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
        if (inTargetFolder) folderCount++;
      }
    }
  };

  for (const doc of doctors) {
    if (subObj[doc] && Array.isArray(subObj[doc].root)) {
      walk(subObj[doc].root, false);
    }
  }
  return Math.max(maxNum, folderCount) + 1;
}

function waCanonicalFileName(sectionKind, nextNum, ext, description) {
  if (sectionKind === "results") {
    const d = String(description || "").toLowerCase();
    if (/ميد|midterm|mid\b/i.test(d)) return nextNum <= 1 ? `Midterm Results.${ext}` : `Midterm Results ${nextNum}.${ext}`;
    if (/فاينل|final/i.test(d)) return nextNum <= 1 ? `Final Results.${ext}` : `Final Results ${nextNum}.${ext}`;
    return `Results ${nextNum}.${ext}`;
  }
  const { prefix } = waSectionMeta(sectionKind);
  return `${prefix} ${nextNum}.${ext}`;
}

function waBuildScopeTree(rtdb) {
  const tree = {};
  const dbObj = rtdb && rtdb.database && typeof rtdb.database === "object" ? rtdb.database : {};
  for (const [subName, subVal] of Object.entries(dbObj)) {
    if (!subVal || typeof subVal !== "object") continue;
    const docs = Array.isArray(subVal.doctors) ? subVal.doctors : [];
    const docMap = {};
    for (const d of docs) {
      const rootArr = Array.isArray(subVal[d]?.root) ? subVal[d].root : [];
      docMap[d] = rootArr
        .filter((n) => n && n.type === "folder" && n.name)
        .map((n) => String(n.name));
    }
    tree[subName] = docMap;
  }
  return tree;
}

function waGuessSectionKind(folderName) {
  const k = String(folderName || "").trim().toLowerCase();
  if (/sheet|شيت|حل شيت/.test(k)) return "sheet";
  if (/section|سكشن|سكاشن/.test(k)) return "section";
  if (/result|درج|نتيج/.test(k)) return "results";
  return "lecture";
}

function waCountAndNextNumberForDoctor(dbObj, subjectName, doctorName, folderName, sectionKind) {
  const { prefix } = waSectionMeta(sectionKind);
  let maxNum = 0;
  let folderCount = 0;
  const rootArr = dbObj?.[subjectName]?.[doctorName]?.root;
  const prefixRe = new RegExp(`^${prefix}\\s+(\\d+)`, "i");
  const walk = (nodes, inTarget) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (node.type === "folder") {
        const isMatch = inTarget || String(node.name || "").trim().toLowerCase() === String(folderName || "").trim().toLowerCase();
        walk(node.children || [], isMatch);
      } else {
        const nm = String(node.name || "").trim();
        const m = nm.match(prefixRe);
        if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
        if (inTarget) folderCount++;
      }
    }
  };
  if (Array.isArray(rootArr)) walk(rootArr, false);
  return Math.max(maxNum, folderCount) + 1;
}

function waNormAr(s) {
  return String(s || "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .trim()
    .toLowerCase();
}

function waMatchDoctorInList(docs, rawDoctor) {
  const q = waNormAr(String(rawDoctor || "").replace(/^د\//, ""));
  if (!q || !Array.isArray(docs)) return null;
  const exact = docs.find((d) => waNormAr(String(d).replace(/^د\//, "")) === q);
  if (exact) return exact;
  return docs.find((d) => {
    const dn = waNormAr(String(d).replace(/^د\//, ""));
    return dn.includes(q) || q.includes(dn);
  }) || null;
}

function waCanonicalAppScopeKey(scopeKey) {
  const m = String(scopeKey || "").match(/^ميكانيكا__(third|fourth)_(production|power|mechatronics)__(term[12])$/i);
  if (m) return `ميكانيكا__${m[1].toLowerCase()}__${m[3].toLowerCase()}`;
  return String(scopeKey || "");
}

async function waStoreFileToDriveAndRtdb({ scopeKey, subjectName, doctorName, folderName: explicitFolderName, sectionKind, canonicalName: explicitCanonicalName, description, originalName, ext, bytes, mimeType, waId, db }, env) {
  scopeKey = waCanonicalAppScopeKey(scopeKey);
  const rtdb = await getDatabase(scopeKey, env);
  if (!rtdb.database || typeof rtdb.database !== "object") rtdb.database = {};
  const chosenSubject = subjectName;
  const subObj = rtdb.database[chosenSubject];
  if (!subObj || typeof subObj !== "object") throw new Error(`Subject not in tree: ${chosenSubject}`);
  const chosenDoctor = doctorName;
  if (!subObj[chosenDoctor] || typeof subObj[chosenDoctor] !== "object") throw new Error(`Doctor not in tree: ${chosenDoctor}`);
  if (!Array.isArray(subObj[chosenDoctor].root)) subObj[chosenDoctor].root = [];

  const folderName = explicitFolderName || waSectionMeta(sectionKind).folderName;
  const nextNum = waCountAndNextNumberForDoctor(rtdb.database, chosenSubject, chosenDoctor, folderName, sectionKind);
  const canonicalName = explicitCanonicalName || waCanonicalFileName(sectionKind, nextNum, ext, description);

  const accessToken = await getDriveAccessToken(env);
  const scopeFolderName = await formatScopeDriveName(scopeKey, env);
  let currentFolderId = env.DRIVE_FOLDER_ID || "1T0MwUb-dc3UN3hMjrio1GVT6lm1mQl4Q";
  currentFolderId = await getOrCreateDriveFolder(accessToken, "Scopes", currentFolderId);
  currentFolderId = await getOrCreateScopeDriveFolder(accessToken, scopeKey, scopeFolderName, currentFolderId);
  currentFolderId = await getOrCreateDriveFolder(accessToken, chosenSubject, currentFolderId);
  currentFolderId = await getOrCreateDriveFolder(accessToken, chosenDoctor, currentFolderId);
  currentFolderId = await getOrCreateDriveFolder(accessToken, folderName, currentFolderId);

  const fileBlob = new File([bytes], canonicalName, { type: mimeType || "application/octet-stream" });
  const uploaded = await uploadToDriveMultipart(accessToken, fileBlob, currentFolderId);
  const fileLink = uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`;

  const rootArr = subObj[chosenDoctor].root;
  let secFolder = rootArr.find((f) => f && f.type === "folder" && String(f.name || "").trim().toLowerCase() === folderName.toLowerCase());
  if (!secFolder) {
    secFolder = { id: Date.now().toString(36), name: folderName, ts: Date.now(), type: "folder", children: [] };
    rootArr.push(secFolder);
  }
  if (!Array.isArray(secFolder.children)) secFolder.children = [];
  secFolder.children.push({
    id: Date.now().toString(36),
    name: canonicalName,
    ts: Date.now(),
    type: "file",
    link: fileLink,
    description: String(description || ""),
    originalName: String(originalName || canonicalName),
    uploadedVia: "whatsapp",
  });

  const dbToken = await getRtdbAccessToken(env);
  await fetch(`${scopedDbBase(scopeKey, env)}/.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: JSON.stringify(rtdb) }),
  });

  if (db) {
    await db
      .prepare(
        `INSERT INTO wa_bot_files(drive_file_id, drive_parent_id, scope_key, subject_name, doctor_name, section_kind, folder_name, file_name, description, uploader_wa_id, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(uploaded.id, currentFolderId, scopeKey, chosenSubject, chosenDoctor, sectionKind, folderName, canonicalName, String(description || ""), String(waId || ""), Date.now())
      .run();
    await waLogAudit(db, waId, "upload", `${scopeKey}/${chosenSubject}/${folderName}/${canonicalName}`, { driveId: uploaded.id });
  }

  await sendFcmNewFiles(
    `📂 New file — ${chosenSubject}`,
    `${canonicalName} (${chosenSubject} › ${chosenDoctor} › ${folderName})`,
    scopeKey,
    env,
    { type: "new_file", subject: chosenSubject, doctor: chosenDoctor, folderPath: folderName, fileName: canonicalName }
  );

  return { canonicalName, scopeFolderName, chosenSubject, chosenDoctor, folderName, fileLink, driveFileId: uploaded.id };
}

async function waResolveBotFile(db, scopeKey, targetHint) {
  const hint = String(targetHint || "").trim();
  const notDel = "(deleted_at IS NULL OR deleted_at = 0)";
  if (!hint || /آخر|الاخير|last|recent|ده|الملف ده/i.test(hint)) {
    return await db
      .prepare(`SELECT * FROM wa_bot_files WHERE scope_key=? AND ${notDel} ORDER BY created_at DESC LIMIT 1`)
      .bind(scopeKey)
      .first();
  }
  const exact = await db
    .prepare(`SELECT * FROM wa_bot_files WHERE scope_key=? AND ${notDel} AND (LOWER(file_name)=LOWER(?) OR drive_file_id=?) ORDER BY created_at DESC LIMIT 1`)
    .bind(scopeKey, hint, hint)
    .first();
  if (exact) return exact;
  return await db
    .prepare(`SELECT * FROM wa_bot_files WHERE scope_key=? AND ${notDel} AND LOWER(file_name) LIKE LOWER(?) ORDER BY created_at DESC LIMIT 1`)
    .bind(scopeKey, `%${hint}%`)
    .first();
}

async function waExecuteFileRenameOrRenumber(botFile, newName, env, db, waId) {
  const accessToken = await getDriveAccessToken(env);
  await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(botFile.drive_file_id)}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: newName }),
  });

  const rtdb = await getDatabase(botFile.scope_key, env);
  const rootArr = rtdb?.database?.[botFile.subject_name]?.[botFile.doctor_name]?.root;
  if (Array.isArray(rootArr)) {
    const folder = rootArr.find((f) => f && f.type === "folder" && f.name === botFile.folder_name);
    if (folder && Array.isArray(folder.children)) {
      const item = folder.children.find((c) => c && c.name === botFile.file_name);
      if (item) item.name = newName;
    }
    const dbToken = await getRtdbAccessToken(env);
    await fetch(`${scopedDbBase(botFile.scope_key, env)}/.json?access_token=${encodeURIComponent(dbToken)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: JSON.stringify(rtdb) }),
    });
  }
  await db.prepare("UPDATE wa_bot_files SET file_name=? WHERE id=?").bind(newName, botFile.id).run();
  await waLogAudit(db, waId, "rename", `${botFile.scope_key}/${botFile.file_name}`, { newName });
}

async function waExecuteFileDelete(botFile, env, db, waId) {
  // SOFT DELETE: keep bytes in Google Drive intact; remove from RTDB & mark deleted_at in D1, log restorable snapshot in adminAudit
  const nowTs = Date.now();
  const rtdb = await getDatabase(botFile.scope_key, env);
  const rootArr = rtdb?.database?.[botFile.subject_name]?.[botFile.doctor_name]?.root;
  let removedItem = null;
  if (Array.isArray(rootArr)) {
    const folder = rootArr.find((f) => f && f.type === "folder" && f.name === botFile.folder_name);
    if (folder && Array.isArray(folder.children)) {
      const idx = folder.children.findIndex((c) => c && c.name === botFile.file_name);
      if (idx !== -1) {
        removedItem = folder.children.splice(idx, 1)[0];
      }
    }
    const dbToken = await getRtdbAccessToken(env);
    const base = scopedDbBase(botFile.scope_key, env);
    const qAuth = `?access_token=${encodeURIComponent(dbToken)}`;
    await fetch(`${base}/.json${qAuth}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: JSON.stringify(rtdb) }),
    });
    const payloadSnap = removedItem || {
      id: "soft_" + nowTs,
      name: botFile.file_name,
      ts: botFile.created_at || nowTs,
      type: "file",
      link: `https://drive.google.com/file/d/${botFile.drive_file_id}/view`,
      description: botFile.description || "",
      uploadedVia: "whatsapp",
    };
    await fetch(`${base}/adminAudit.json${qAuth}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "WA_DELETE",
        target: `${botFile.subject_name} › ${botFile.doctor_name} › ${botFile.folder_name}`,
        details: `${botFile.file_name} (Soft deleted via WhatsApp)`,
        actor: `whatsapp:${waId}`,
        ts: nowTs,
        time: new Date(nowTs).toLocaleString("en-GB", { hour12: false }),
        restoreData: {
          kind: "file",
          subject: botFile.subject_name,
          doctor: botFile.doctor_name,
          folderPath: [botFile.folder_name],
          payload: payloadSnap,
          waBotFileId: botFile.id,
        },
        restored: false,
      }),
    }).catch(() => { });
  }
  await db.prepare("UPDATE wa_bot_files SET deleted_at=? WHERE id=?").bind(nowTs, botFile.id).run();
  await waLogAudit(db, waId, "soft_delete", `${botFile.scope_key}/${botFile.file_name}`, { driveId: botFile.drive_file_id });
}

async function waExecuteFileMove(botFile, targetScopeKey, targetSectionKind, env, db, waId, opts = {}) {
  const accessToken = await getDriveAccessToken(env);
  const newScopeName = await formatScopeDriveName(targetScopeKey, env);
  const rtdbTarget = await getDatabase(targetScopeKey, env);
  if (!rtdbTarget.database || typeof rtdbTarget.database !== "object") rtdbTarget.database = {};
  const targetSubjects = Object.keys(rtdbTarget.database);
  const targetSubject = (opts.targetSubject && rtdbTarget.database[opts.targetSubject])
    ? opts.targetSubject
    : ((rtdbTarget.database[botFile.subject_name]) ? botFile.subject_name : (targetSubjects[0] || botFile.subject_name));
  const subObj = rtdbTarget.database[targetSubject];
  if (!subObj) throw new Error(`Target subject not found in tree: ${targetSubject}`);
  if (!Array.isArray(subObj.doctors)) subObj.doctors = [];
  const docs = subObj.doctors;
  let targetDoctor = (opts.targetDoctor && subObj[opts.targetDoctor])
    ? opts.targetDoctor
    : (waMatchDoctorInList(docs, opts.targetDoctor) || (opts.targetDoctor && String(opts.targetDoctor).trim()) || (subObj[botFile.doctor_name] ? botFile.doctor_name : docs[0]));
  if (!targetDoctor) throw new Error(`Target doctor not found in tree: ${opts.targetDoctor || targetDoctor}`);
  if (!subObj[targetDoctor]) {
    if (!docs.includes(targetDoctor)) docs.push(targetDoctor);
    subObj[targetDoctor] = { root: [] };
  }
  if (!Array.isArray(subObj[targetDoctor].root)) subObj[targetDoctor].root = [];

  const targetFolderName = opts.targetFolderName || waSectionMeta(targetSectionKind).folderName;
  let newParentId = env.DRIVE_FOLDER_ID || "1T0MwUb-dc3UN3hMjrio1GVT6lm1mQl4Q";
  newParentId = await getOrCreateDriveFolder(accessToken, "Scopes", newParentId);
  newParentId = await getOrCreateScopeDriveFolder(accessToken, targetScopeKey, newScopeName, newParentId);
  newParentId = await getOrCreateDriveFolder(accessToken, targetSubject, newParentId);
  newParentId = await getOrCreateDriveFolder(accessToken, targetDoctor, newParentId);
  newParentId = await getOrCreateDriveFolder(accessToken, targetFolderName, newParentId);

  const ext = waGetExtension(botFile.file_name, "");
  const nextNum = waCountAndNextNumberForDoctor(rtdbTarget.database, targetSubject, targetDoctor, targetFolderName, targetSectionKind);
  const newFileName = opts.newFileName || waCanonicalFileName(targetSectionKind, nextNum, ext, botFile.description);

  const removeQ = botFile.drive_parent_id ? `&removeParents=${encodeURIComponent(botFile.drive_parent_id)}` : "";
  await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(botFile.drive_file_id)}?addParents=${encodeURIComponent(newParentId)}${removeQ}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: newFileName }),
  });

  let movedItem = null;
  const rtdbSrc = botFile.scope_key === targetScopeKey ? rtdbTarget : await getDatabase(botFile.scope_key, env);
  const srcRoot = rtdbSrc?.database?.[botFile.subject_name]?.[botFile.doctor_name]?.root;
  if (Array.isArray(srcRoot)) {
    const srcFolder = srcRoot.find((f) => f && f.type === "folder" && f.name === botFile.folder_name);
    if (srcFolder && Array.isArray(srcFolder.children)) {
      const idx = srcFolder.children.findIndex((c) => c && c.name === botFile.file_name);
      if (idx !== -1) {
        movedItem = srcFolder.children.splice(idx, 1)[0];
      }
    }
  }
  const newItem = {
    ...(movedItem || { id: Date.now().toString(36), ts: Date.now(), type: "file", link: `https://drive.google.com/file/d/${botFile.drive_file_id}/view`, uploadedVia: "whatsapp" }),
    name: newFileName,
  };
  let dstFolder = subObj[targetDoctor].root.find((f) => f && f.type === "folder" && f.name === targetFolderName);
  if (!dstFolder) {
    dstFolder = { id: Date.now().toString(36), name: targetFolderName, ts: Date.now(), type: "folder", children: [] };
    subObj[targetDoctor].root.push(dstFolder);
  }
  if (!Array.isArray(dstFolder.children)) dstFolder.children = [];
  dstFolder.children.push(newItem);

  const dbToken = await getRtdbAccessToken(env);
  if (botFile.scope_key !== targetScopeKey) {
    await fetch(`${scopedDbBase(botFile.scope_key, env)}/.json?access_token=${encodeURIComponent(dbToken)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: JSON.stringify(rtdbSrc) }),
    });
  }
  await fetch(`${scopedDbBase(targetScopeKey, env)}/.json?access_token=${encodeURIComponent(dbToken)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: JSON.stringify(rtdbTarget) }),
  });

  await db
    .prepare("UPDATE wa_bot_files SET drive_parent_id=?, scope_key=?, subject_name=?, doctor_name=?, section_kind=?, folder_name=?, file_name=? WHERE id=?")
    .bind(newParentId, targetScopeKey, targetSubject, targetDoctor, targetSectionKind, targetFolderName, newFileName, botFile.id)
    .run();
  await waLogAudit(db, waId, "move", `${botFile.scope_key}/${botFile.file_name}`, { targetScopeKey, targetFolderName, newFileName });
  return { newFileName, newScopeName, targetSubject, targetFolderName };
}

async function handleAdminWaBindings(request, env) {
  const body = await request.json().catch(() => ({}));
  const scopeKey = normalizeScopeKey(body.scopeKey, env);
  const perm = await getCallerPermission(request, body, scopeKey, env);
  if (!perm.allowed) return jsonResponse(request, { error: "Admin permission required" }, 403);
  const db = env.CHAT_DB;
  if (!db) return jsonResponse(request, { ok: true, admins: [] });
  await ensureWaTables(db);
  const rows = await db
    .prepare("SELECT wa_id, role, scope_key, subject_name, doctor_name, updated_at FROM wa_bindings_v2 ORDER BY updated_at DESC")
    .all()
    .then((r) => r.results || [])
    .catch(() => []);
  const byWa = new Map();
  for (const r of rows) {
    if (!byWa.has(r.wa_id)) byWa.set(r.wa_id, { wa_id: r.wa_id, roles: [], scopes: new Set(), subjects: new Set(), doctors: new Set() });
    const entry = byWa.get(r.wa_id);
    entry.roles.push({
      role: r.role,
      scope_key: r.scope_key,
      scope_ar: r.scope_key ? waScopeArabicName(r.scope_key) : "جميع الأقسام",
      subject_name: r.subject_name || null,
      doctor_name: r.doctor_name || null,
    });
    entry.scopes.add(r.scope_key ? waScopeArabicName(r.scope_key) : "جميع الأقسام");
    if (r.subject_name) entry.subjects.add(r.subject_name);
    if (r.doctor_name) entry.doctors.add(r.doctor_name);
  }
  const admins = Array.from(byWa.values()).map((a) => ({
    wa_id: a.wa_id,
    scopes: Array.from(a.scopes),
    subjects: Array.from(a.subjects),
    doctors: Array.from(a.doctors),
    roles: a.roles,
  }));
  return jsonResponse(request, { ok: true, admins });
}

async function waGetBindings(db, waId, ownerFlag) {
  const rows = await db
    .prepare("SELECT id, wa_id, role, scope_key, subject_name, doctor_name, notified, updated_at FROM wa_bindings_v2 WHERE wa_id=? ORDER BY id ASC")
    .bind(waId)
    .all()
    .then((r) => r.results || [])
    .catch(() => []);
  if (ownerFlag && !rows.some((r) => r.role === "general_admin")) {
    return [{ role: "general_admin", scope_key: null, subject_name: null, doctor_name: null, notified: 1 }, ...rows];
  }
  return rows;
}

async function waAddBinding(db, waId, { role, scopeKey, subjectName, doctorName, notified = 1 }) {
  const existing = await db
    .prepare("SELECT id FROM wa_bindings_v2 WHERE wa_id=? AND role=? AND COALESCE(scope_key,'')=? AND COALESCE(subject_name,'')=? AND COALESCE(doctor_name,'')=?")
    .bind(waId, role, scopeKey || "", subjectName || "", doctorName || "")
    .first();
  if (existing) {
    await db.prepare("UPDATE wa_bindings_v2 SET notified=?, updated_at=? WHERE id=?").bind(notified ? 1 : 0, Date.now(), existing.id).run();
    return existing.id;
  }
  const res = await db
    .prepare("INSERT INTO wa_bindings_v2(wa_id, role, scope_key, subject_name, doctor_name, notified, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)")
    .bind(waId, role, scopeKey || null, subjectName || null, doctorName || null, notified ? 1 : 0, Date.now())
    .run();
  return res?.meta?.last_row_id || 0;
}

function waFormatRoleItem(b) {
  if (b.role === "general_admin") return "جميع الأقسام (أدمن عام)";
  const scAr = b.scope_key ? waScopeArabicName(b.scope_key) : "جميع الأقسام";
  if (b.subject_name && b.doctor_name) return `${b.subject_name} - ${b.doctor_name} (${scAr})`;
  if (b.subject_name) return `${b.subject_name} (${scAr})`;
  return scAr;
}

function waFormatRolesList(bindings) {
  return bindings.map(waFormatRoleItem).join("، ");
}

function waBindingAllowedLabel(binding) {
  if (Array.isArray(binding)) return waFormatRolesList(binding);
  return waFormatRoleItem(binding);
}

function waMatchSectionInList(realSections, requested) {
  if (!Array.isArray(realSections) || realSections.length === 0) return null;
  const q = String(requested || "").trim().toLowerCase();
  if (!q) return null;
  const exact = realSections.find((s) => String(s).trim().toLowerCase() === q);
  if (exact) return exact;
  const aliases = [
    ["lecture", "lectures", "محاضرة", "محاضرات", "المحاضرات"],
    ["حل شيت", "حل شيتات", "solutions", "sheet solutions"],
    ["sheet", "sheets", "شيت", "شيتات", "الشيتات"],
    ["section", "sections", "سكشن", "سكاشن", "السكاشن"],
    ["result", "results", "درجة", "درجات", "الدرجات", "نتيجة", "نتايج"],
  ];
  for (const grp of aliases) {
    if (grp.some((a) => q.includes(a))) {
      const hit = realSections.find((s) => grp.some((a) => String(s).trim().toLowerCase().includes(a)));
      if (hit) return hit;
    }
  }
  return realSections.find((s) => String(s).trim().toLowerCase().includes(q) || q.includes(String(s).trim().toLowerCase())) || null;
}

async function waStageUploadConfirm({ waId, mediaId, mimeType, originalName, ext, scopeKey, subjectName, doctorName, folderName, sectionKind, canonicalName, description, db, env, trace }) {
  await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
  await db
    .prepare(
      `INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at)
       VALUES(?, 'upload_confirm', ?, ?)
       ON CONFLICT(wa_id) DO UPDATE SET action='upload_confirm', payload_json=excluded.payload_json, created_at=excluded.created_at`
    )
    .bind(
      waId,
      JSON.stringify({ mediaId, mimeType, originalName, ext, scopeKey, subjectName, doctorName, folderName, sectionKind, canonicalName, description }),
      Date.now()
    )
    .run();

  const friendlyTarget = `${waScopeArabicName(scopeKey)} > ${subjectName} > ${doctorName} > ${waFolderArabicName(folderName)}`;
  if (trace) {
    trace.push({ waId, status: "awaiting_confirm", action: "upload_confirm", target: friendlyTarget, canonicalName });
  }
  await waSendInteractive({
    to: waId,
    bodyText: `الملف هيترفع في ${friendlyTarget} باسم ${canonicalName}`,
    options: [
      { id: "act:confirm", title: "تأكيد" },
      { id: "act:edit", title: "تعديل" },
      { id: "act:cancel", title: "إلغاء" },
    ],
    env,
    trace,
  });
}

function waComputeAllowedForScope(bindings, scopeKey, tree) {
  const allSubs = Object.keys(tree || {});
  const hasGeneralOrScope = bindings.some((b) => b.role === "general_admin" || (b.scope_key === scopeKey && !b.subject_name));
  if (hasGeneralOrScope) {
    return { subjects: allSubs, allDoctorsForSubject: (sub) => Object.keys(tree[sub] || {}) };
  }
  const scoped = bindings.filter((b) => b.scope_key === scopeKey);
  const subSet = new Set();
  for (const b of scoped) {
    if (b.subject_name && tree[b.subject_name]) subSet.add(b.subject_name);
  }
  return {
    subjects: Array.from(subSet),
    allDoctorsForSubject: (sub) => {
      const subBindings = scoped.filter((b) => b.subject_name === sub);
      if (subBindings.some((b) => !b.doctor_name)) return Object.keys(tree[sub] || {});
      const docSet = new Set();
      for (const b of subBindings) {
        const matched = waMatchDoctorInList(Object.keys(tree[sub] || {}), b.doctor_name);
        if (matched) docSet.add(matched);
      }
      return Array.from(docSet);
    },
  };
}

async function waGetUserState(db, waId) {
  const row = await db
    .prepare("SELECT current_scope_key, default_scope_key FROM wa_user_state WHERE wa_id=?")
    .bind(waId)
    .first()
    .catch(() => null);
  return {
    current_scope_key: row?.current_scope_key || null,
    default_scope_key: row?.default_scope_key || null,
  };
}

async function waSetCurrentScope(db, waId, scopeKey) {
  await db
    .prepare(
      `INSERT INTO wa_user_state(wa_id, current_scope_key, default_scope_key, updated_at)
       VALUES(?, ?, NULL, ?)
       ON CONFLICT(wa_id) DO UPDATE SET current_scope_key=excluded.current_scope_key, updated_at=excluded.updated_at`
    )
    .bind(waId, scopeKey || null, Date.now())
    .run()
    .catch(() => { });
}

async function waSetDefaultScope(db, waId, scopeKey) {
  await db
    .prepare(
      `INSERT INTO wa_user_state(wa_id, current_scope_key, default_scope_key, updated_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(wa_id) DO UPDATE SET current_scope_key=excluded.current_scope_key, default_scope_key=excluded.default_scope_key, updated_at=excluded.updated_at`
    )
    .bind(waId, scopeKey, scopeKey, Date.now())
    .run()
    .catch(() => { });
}

function waIsGreetingText(text) {
  const t = String(text || "").trim().replace(/[!.،؟?]+/g, "").replace(/\s+/g, " ");
  if (!t || t.length > 40) return false;
  return /^(أهلا+|اهلا+|أهلين|اهلين|مرحبا+|مرحب+|السلامو? عليكم.*|سلام عليكم.*|صباح الخير.*|صباح الفل.*|مساء الخير.*|مساء الفل.*|ازيك.*|عامل ايه.*|هاي+|هلو+|hi+|hey+|hello+)$/i.test(t);
}

async function waHandleGreeting({ waId, bindings, allScopes, userState, env, db, trace }) {
  const docBinding = bindings.find((b) => b.doctor_name);
  const prefixGreet = docBinding
    ? `أهلاً دكتور ${String(docBinding.doctor_name).replace(/^د\//, "").trim()}، انت أدمن على:\n`
    : "أهلاً بيك، انت أدمن على:\n";
  const greet = `${prefixGreet}${waFormatRolesList(bindings)}`;
  if (trace) trace.push({ waId, status: "help_greet", greet });
  await waSendReply(waId, greet, env);

  const isGeneral = bindings.some((b) => b.role === "general_admin");
  const allowedScopes = isGeneral
    ? allScopes
    : Array.from(new Set(bindings.map((b) => b.scope_key).filter(Boolean)));

  const defSk = userState?.default_scope_key;
  if (defSk && allowedScopes.includes(defSk)) {
    await waSetCurrentScope(db, waId, defSk);
    const defNote = `دخلتك على السكوب الأساسي بتاعك: ${waScopeArabicName(defSk)} (تقدر تقولي "غير السكوب" في أي وقت).`;
    if (trace) trace.push({ waId, status: "entered_default_scope", scopeKey: defSk, note: defNote });
    await waSendReply(waId, defNote, env);
    await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: { scopeKey: defSk }, env, db, trace });
    return;
  }

  await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: {}, env, db, trace });
}

async function waSendAdminAddScopePicker({ waId, targetPhone, allScopes, dept = null, env, db, trace }) {
  const deptOrder = ["إعدادي", "ميكانيكا", "كهرباء", "اتصالات", "مدني", "عمارة"];
  const deptSet = new Set(allScopes.map(waGetDeptOfScope));
  const allowedDepts = [
    ...deptOrder.filter((d) => deptSet.has(d)),
    ...Array.from(deptSet).filter((d) => !deptOrder.includes(d)),
  ];

  if (!dept) {
    const choices = {};
    const options = allowedDepts.slice(0, 9).map((d, idx) => {
      const id = `dp:${idx}`;
      choices[id] = d;
      return { id, title: d };
    });
    choices["dp:all"] = "__ALL__";
    options.push({ id: "dp:all", title: "كل الأقسام" });
    await db
      .prepare(
        `INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at)
         VALUES(?, 'admin_add', ?, ?)
         ON CONFLICT(wa_id) DO UPDATE SET action='admin_add', payload_json=excluded.payload_json, created_at=excluded.created_at`
      )
      .bind(waId, JSON.stringify({ step: "dept", targetPhone, dept: null, choices }), Date.now())
      .run();
    if (trace) trace.push({ waId, status: "admin_add_scope_picker", step: "dept", targetPhone });
    await waSendInteractive({
      to: waId,
      bodyText: `اختار القسم لتعيين الرقم ${targetPhone} أدمن عليه (أو كل الأقسام):`,
      options,
      env,
      trace,
      buttonLabel: "اختار القسم",
    });
    return;
  }

  const scopesInDept = allScopes.filter((sk) => waGetDeptOfScope(sk) === dept);
  if (scopesInDept.length === 1) {
    await waStageAdminAddConfirm({ waId, targetPhone, namedScope: scopesInDept[0], matchedSubject: null, matchedDoctor: null, env, db, trace });
    return;
  }

  const choices = {};
  const allOpts = scopesInDept.map((sk, idx) => {
    const id = `sc:${idx}`;
    choices[id] = sk;
    return { id, title: waScopeArabicName(sk) };
  });
  choices["sc:all"] = "__ALL__";
  allOpts.push({ id: "sc:all", title: "كل الأقسام" });

  await db
    .prepare(
      `INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at)
       VALUES(?, 'admin_add', ?, ?)
       ON CONFLICT(wa_id) DO UPDATE SET action='admin_add', payload_json=excluded.payload_json, created_at=excluded.created_at`
    )
    .bind(waId, JSON.stringify({ step: "scope", targetPhone, dept, choices }), Date.now())
    .run();
  if (trace) trace.push({ waId, status: "admin_add_scope_picker", step: "scope", dept, targetPhone });
  const totalPages = Math.ceil(allOpts.length / 10);
  for (let p = 0; p < totalPages; p++) {
    const chunk = allOpts.slice(p * 10, (p + 1) * 10);
    const bodyText = totalPages > 1
      ? `اختار الفرقة والترم في ${dept} لتعيين ${targetPhone} (${p + 1}/${totalPages}):`
      : `اختار الفرقة والترم في ${dept} لتعيين ${targetPhone}:`;
    await waSendInteractive({
      to: waId,
      bodyText,
      options: chunk,
      env,
      trace,
      buttonLabel: totalPages > 1 ? `قائمة ${p + 1}` : "اختار الفرقة",
    });
  }
}

async function waStageAdminAddConfirm({ waId, targetPhone, namedScope, matchedSubject = null, matchedDoctor = null, env, db, trace }) {
  const canonScope = namedScope ? waCanonicalAppScopeKey(namedScope) : null;
  const roleToAssign = matchedDoctor ? "doctor_admin" : (canonScope ? "subject_admin" : "general_admin");
  const roleAr = matchedDoctor ? "أدمن دكتور" : (canonScope ? (matchedSubject ? "أدمن مادة" : "أدمن قسم") : "أدمن عام (كل الأقسام)");
  const scopeParts = [canonScope ? waScopeArabicName(canonScope) : "كل الأقسام"];
  if (matchedSubject) scopeParts.push(matchedSubject);
  if (matchedDoctor) scopeParts.push(matchedDoctor);
  const scopeLabel = scopeParts.join(" > ");

  await db
    .prepare(
      `INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at)
       VALUES(?, 'admin_add', ?, ?)
       ON CONFLICT(wa_id) DO UPDATE SET action='admin_add', payload_json=excluded.payload_json, created_at=excluded.created_at`
    )
    .bind(
      waId,
      JSON.stringify({
        step: "confirm",
        targetPhone,
        roleToAssign,
        namedScope: canonScope,
        subjectName: matchedSubject,
        doctorName: matchedDoctor,
        scopeLabel,
      }),
      Date.now()
    )
    .run();
  if (trace) trace.push({ waId, status: "awaiting_confirm", action: "admin_add", targetPhone, roleToAssign, roleAr, namedScope: canonScope, scopeLabel });
  await waSendInteractive({
    to: waId,
    bodyText: `تعيين الرقم ${targetPhone}\nالصلاحية: ${roleAr}\nالنطاق: ${scopeLabel}`,
    options: [{ id: "act:confirm", title: "تأكيد" }, { id: "act:cancel", title: "إلغاء" }],
    env,
    trace,
  });
}

async function waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state = {}, env, db, trace }) {
  const isGeneral = bindings.some((b) => b.role === "general_admin");
  const allowedScopes = isGeneral
    ? allScopes
    : Array.from(new Set(bindings.map((b) => b.scope_key).filter(Boolean)));

  if (allowedScopes.length === 0) {
    await waSendReply(waId, "مفيش أقسام مضافة لصلاحيتك حالياً.", env);
    return;
  }

  let { dept, scopeKey, subjectName, doctorName, folderName } = state;

  // 1. Two-Level Scope Picker: Level 1 = Department/Program -> Level 2 = Year x Term (x Division)
  if (!scopeKey) {
    if (allowedScopes.length === 1) {
      scopeKey = allowedScopes[0];
      await waSetCurrentScope(db, waId, scopeKey);
    } else {
      const deptOrder = ["إعدادي", "ميكانيكا", "كهرباء", "اتصالات", "مدني", "عمارة"];
      const deptSet = new Set(allowedScopes.map(waGetDeptOfScope));
      const allowedDepts = [
        ...deptOrder.filter((d) => deptSet.has(d)),
        ...Array.from(deptSet).filter((d) => !deptOrder.includes(d)),
      ];

      if (!dept) {
        if (allowedDepts.length === 1) {
          dept = allowedDepts[0];
        } else {
          const choices = {};
          const options = allowedDepts.slice(0, 10).map((d, idx) => {
            const id = `dp:${idx}`;
            choices[id] = d;
            return { id, title: d };
          });
          await db
            .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
            .bind(waId, JSON.stringify({ step: "dept", state: { hasPendingFile: Boolean(state.hasPendingFile) }, choices }), Date.now())
            .run();
          await waSendInteractive({ to: waId, bodyText: "اختار القسم / البرنامج:", options, env, trace, buttonLabel: "اختار القسم" });
          return;
        }
      }

      const scopesInDept = allowedScopes.filter((sk) => waGetDeptOfScope(sk) === dept);
      if (scopesInDept.length === 1) {
        scopeKey = scopesInDept[0];
        await waSetCurrentScope(db, waId, scopeKey);
      } else {
        const choices = {};
        const allOpts = scopesInDept.map((sk, idx) => {
          const id = `sc:${idx}`;
          choices[id] = sk;
          return { id, title: waScopeArabicName(sk) };
        });
        await db
          .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
          .bind(waId, JSON.stringify({ step: "scope", state: { dept, hasPendingFile: Boolean(state.hasPendingFile) }, choices }), Date.now())
          .run();
        const totalPages = Math.ceil(allOpts.length / 10);
        for (let p = 0; p < totalPages; p++) {
          const chunk = allOpts.slice(p * 10, (p + 1) * 10);
          const bodyText = totalPages > 1
            ? `اختار الفرقة والترم في ${dept} (${p + 1}/${totalPages}):`
            : `اختار الفرقة والترم في ${dept}:`;
          await waSendInteractive({ to: waId, bodyText, options: chunk, env, trace, buttonLabel: totalPages > 1 ? `قائمة ${p + 1}` : "اختار الفرقة" });
        }
        return;
      }
    }
  }

  // Load live RTDB tree (never cached!)
  const { effectiveScope, rtdb } = await waGetLiveDatabase(scopeKey, env);
  scopeKey = effectiveScope;
  const tree = waBuildScopeTree(rtdb);
  const { subjects, allDoctorsForSubject } = waComputeAllowedForScope(bindings, scopeKey, tree);

  if (subjects.length === 0) {
    await waSendReply(waId, `مفيش مواد متاحة لصلاحيتك في ${waScopeArabicName(scopeKey)}.`, env);
    return;
  }

  // 2. Subject level (skip if single option)
  if (!subjectName) {
    if (subjects.length === 1) {
      subjectName = subjects[0];
    } else {
      const choices = {};
      const options = subjects.slice(0, 10).map((sub, idx) => {
        const id = `sub:${idx}`;
        choices[id] = sub;
        return { id, title: sub };
      });
      await db
        .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
        .bind(waId, JSON.stringify({ step: "subject", state: { scopeKey }, choices }), Date.now())
        .run();
      await waSendInteractive({ to: waId, bodyText: `اختار المادة في ${waScopeArabicName(scopeKey)}:`, options, env, trace, buttonLabel: "اختار المادة" });
      return;
    }
  }

  // 3. Doctor level (skip if single option)
  const doctors = allDoctorsForSubject(subjectName);
  if (doctors.length === 0) {
    await waSendReply(waId, `مفيش دكاترة مضافة في مادة ${subjectName} — أضف الدكتور من التطبيق الأول.`, env);
    return;
  }
  if (!doctorName) {
    if (doctors.length === 1) {
      doctorName = doctors[0];
    } else {
      const choices = {};
      const options = doctors.slice(0, 10).map((doc, idx) => {
        const id = `doc:${idx}`;
        choices[id] = doc;
        return { id, title: doc };
      });
      await db
        .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
        .bind(waId, JSON.stringify({ step: "doctor", state: { scopeKey, subjectName }, choices }), Date.now())
        .run();
      await waSendInteractive({ to: waId, bodyText: `اختار الدكتور في مادة ${subjectName}:`, options, env, trace, buttonLabel: "اختار الدكتور" });
      return;
    }
  }

  // 4. Section level (skip if single option)
  const sections = tree[subjectName]?.[doctorName] || [];
  if (sections.length === 0) {
    await waSendReply(waId, `مفيش أقسام مضافة عند ${doctorName} في مادة ${subjectName} — أضف القسم من التطبيق الأول.`, env);
    return;
  }
  if (!folderName) {
    if (sections.length === 1) {
      folderName = sections[0];
    } else {
      const choices = {};
      const options = sections.slice(0, 10).map((sec, idx) => {
        const id = `sec:${idx}`;
        choices[id] = sec;
        return { id, title: waFolderArabicName(sec) };
      });
      await db
        .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
        .bind(waId, JSON.stringify({ step: "section", state: { scopeKey, subjectName, doctorName }, choices }), Date.now())
        .run();
      await waSendInteractive({ to: waId, bodyText: `اختار القسم عند ${doctorName} (${subjectName}):`, options, env, trace, buttonLabel: "اختار القسم" });
      return;
    }
  }

  // 5. Target section settled -> ask open-ended description
  await db
    .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
    .bind(waId, JSON.stringify({ step: "await_description", state: { scopeKey, subjectName, doctorName, folderName }, choices: {} }), Date.now())
    .run();
  if (trace) trace.push({ waId, status: "await_description", scopeKey, subjectName, doctorName, folderName });
  await waSendReply(
    waId,
    `تمام (${waScopeArabicName(scopeKey)} > ${subjectName} > ${doctorName} > ${waFolderArabicName(folderName)}). ابعتلي الوصف (مثلاً: دي المحاضرة رقم 6)${state.hasPendingFile ? "" : " مع الملف"}.`,
    env
  );
}

async function waPrepareUploadConfirmation({ waId, bindings, scopeKey, mediaId, mimeType, originalName, ext, description, preResolved = null, env, db, trace }) {
  const allScopes = await getAllScopeKeys(env);
  const isGeneral = bindings.some((b) => b.role === "general_admin");
  const allowedScopes = isGeneral ? allScopes : Array.from(new Set(bindings.map((b) => b.scope_key).filter(Boolean)));
  let targetScope = preResolved?.scopeKey || (allowedScopes.includes(scopeKey) ? scopeKey : allowedScopes[0]);

  const { effectiveScope: initEffScope, rtdb: initialRtdb } = await waGetLiveDatabase(targetScope, env);
  const initialTree = waBuildScopeTree(initialRtdb);
  const scopeDisplayList = allowedScopes.map((s) => ({ key: s, name: waScopeArabicName(s) }));

  let parsed = preResolved ? {
    outOfTree: false,
    requestedScope: preResolved.scopeKey || null,
    subject: preResolved.subjectName || null,
    doctor: preResolved.doctorName || null,
    section: preResolved.folderName || null,
    namingMode: "none",
    customName: null,
    fileNumber: null,
    isResults: false,
  } : null;

  if (!parsed || !parsed.subject || !parsed.section) {
    const aiParsed = await waCallGemini(
      [
        {
          text: `Resolve the upload placement AND file naming intent inside the app tree: scope > subject > doctor > section > file.
Allowed scopes for this admin: ${JSON.stringify(scopeDisplayList)}.
Active scope (${waScopeArabicName(targetScope)}) real tree { subject: { doctor: [sections] } }: ${JSON.stringify(initialTree)}.
User description: "${description}"
Original filename: "${originalName}"

Rules:
- NEVER invent a subject, doctor, or section not present in the real tree.
- ONLY set outOfTree=true if the user EXPLICITLY asks to place a file loose outside folders or create a brand-new subject/doctor/section. If the user names a subject, doctor, or section using Arabic/English synonyms or typos (e.g. "محاضرات" for "Lectures", "شيتات" for "Sheets", "محي" for "د/محمد محي"), map it to the closest matching entry in the tree and set outOfTree=false.
- Extract requestedScope (key from Allowed scopes, or any scope name if user named one outside Allowed scopes), subject, doctor, section, isResults (boolean).
- Naming intent (semantic, tolerate typos):
  * "original": user asked to keep original filename (e.g. "ارفعها بنفس اسم الملف", "بنفس الاسم", "نفس اسم الفايل")
  * "custom": user gave an explicit custom name (e.g. "ارفعها بالاسم ده: ملخص الميد", "سميها مراجعة") -> put clean name in customName
  * "numbered": user stated a number (e.g. "المحاضرة الأولى"->1, "التالتة"->3, "رقم 6"->6, "شيت 2"->2) -> put integer in fileNumber
  * "none": user gave NO usable name or number (do NOT invent a number!)
Return ONLY valid JSON:
{"outOfTree": boolean, "requestedScope": string|null, "subject": string|null, "doctor": string|null, "section": string|null, "namingMode": "original"|"custom"|"numbered"|"none", "customName": string|null, "fileNumber": number|null, "isResults": boolean}`,
        },
      ],
      env,
      true
    );
    parsed = {
      ...aiParsed,
      requestedScope: preResolved?.scopeKey || aiParsed?.requestedScope || null,
      subject: preResolved?.subjectName || aiParsed?.subject || null,
      doctor: preResolved?.doctorName || aiParsed?.doctor || null,
      section: preResolved?.folderName || aiParsed?.section || null,
    };
  } else {
    const numOnly = await waCallGemini(
      [{
        text: `From this upload description "${description}" (original filename: "${originalName}"), extract naming intent semantically (tolerate typos):
- "original": keep original filename ("بنفس اسم الملف" / "نفس الاسم")
- "custom": explicit custom name ("بالاسم ده: ..." / "سميها ...") -> put in customName
- "numbered": stated lecture/sheet/section number -> integer in fileNumber
- "none": no usable name/number given (never invent one!)
Also extract isResults (boolean). Return ONLY JSON: {"namingMode": "original"|"custom"|"numbered"|"none", "customName": string|null, "fileNumber": number|null, "isResults": boolean}` }],
      env,
      true
    ).catch(() => ({}));
    parsed.namingMode = numOnly?.namingMode || "none";
    parsed.customName = numOnly?.customName || null;
    parsed.fileNumber = numOnly?.fileNumber || null;
    parsed.isResults = Boolean(numOnly?.isResults);
  }

  // Check requestedScope against allowedScopes (normalize canonical app scope keys too)
  if (parsed?.requestedScope) {
    const matchedInAll = allScopes.find((s) => s.toLowerCase() === String(parsed.requestedScope).toLowerCase());
    const allowedCanon = allowedScopes.map(waCanonicalAppScopeKey);
    if (matchedInAll && !allowedScopes.includes(matchedInAll) && !allowedCanon.includes(waCanonicalAppScopeKey(matchedInAll))) {
      await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
      if (trace) trace.push({ waId, status: "binding_refused", reason: "scope_mismatch" });
      await waSendReply(waId, `معلش، صلاحيتك مقتصرة على: ${waFormatRolesList(bindings)} بس. مقدرش أرفع في ${waScopeArabicName(matchedInAll)}.`, env);
      return;
    }
    if (matchedInAll) {
      targetScope = matchedInAll;
    }
  }

  const { effectiveScope: writeScopeKey, rtdb } = await waGetLiveDatabase(targetScope, env);
  await waSetCurrentScope(db, waId, targetScope);
  const tree = waBuildScopeTree(rtdb);
  const { subjects: allowedSubs, allDoctorsForSubject } = waComputeAllowedForScope(bindings, targetScope, tree);
  const allScopeSubs = Object.keys(tree);

  // Check subject boundary against union of bindings
  let chosenSubject = null;
  if (parsed?.subject) {
    const reqSubInScope = allScopeSubs.find((s) => waNormAr(s) === waNormAr(parsed.subject) || waNormAr(s).includes(waNormAr(parsed.subject)));
    if (reqSubInScope && !allowedSubs.includes(reqSubInScope)) {
      await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
      if (trace) trace.push({ waId, status: "binding_refused", reason: "subject_mismatch" });
      await waSendReply(waId, `معلش، صلاحيتك مقتصرة على: ${waFormatRolesList(bindings)} بس. مقدرش أرفع في مادة ${reqSubInScope}.`, env);
      return;
    }
    if (!reqSubInScope && !isGeneral && !bindings.some((b) => b.scope_key === targetScope && !b.subject_name)) {
      await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
      if (trace) trace.push({ waId, status: "binding_refused", reason: "subject_mismatch" });
      await waSendReply(waId, `معلش، صلاحيتك مقتصرة على: ${waFormatRolesList(bindings)} بس.`, env);
      return;
    }
    chosenSubject = reqSubInScope && allowedSubs.includes(reqSubInScope) ? reqSubInScope : null;
  }

  if (parsed?.outOfTree) {
    await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
    if (trace) trace.push({ waId, status: "out_of_tree_refused" });
    await waSendReply(waId, "التعديل ده مش متاح من واتساب — التغييرات اللي بره هيكل المواد والدكاترة بتتعمل يدوي من التطبيق.", env);
    return;
  }

  // Auto-select single allowed subject if missing
  if (!chosenSubject && allowedSubs.length === 1) {
    chosenSubject = allowedSubs[0];
  }
  if (!chosenSubject) {
    await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: { scopeKey: targetScope, hasPendingFile: true }, env, db, trace });
    return;
  }

  const allowedDocs = allDoctorsForSubject(chosenSubject);
  const allSubDocs = Object.keys(tree[chosenSubject] || {});
  let chosenDoctor = null;
  if (parsed?.doctor) {
    const reqDoc = waMatchDoctorInList(allSubDocs, parsed.doctor);
    if (reqDoc && !allowedDocs.includes(reqDoc)) {
      await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
      if (trace) trace.push({ waId, status: "binding_refused", reason: "doctor_mismatch" });
      await waSendReply(waId, `معلش، صلاحيتك مقتصرة على: ${waFormatRolesList(bindings)} بس. مقدرش أرفع عند ${reqDoc}.`, env);
      return;
    }
    chosenDoctor = reqDoc && allowedDocs.includes(reqDoc) ? reqDoc : null;
  }
  if (!chosenDoctor && allowedDocs.length === 1) {
    chosenDoctor = allowedDocs[0];
  }
  if (!chosenDoctor) {
    await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: { scopeKey: targetScope, subjectName: chosenSubject, hasPendingFile: true }, env, db, trace });
    return;
  }

  const realSections = tree[chosenSubject]?.[chosenDoctor] || [];
  if (realSections.length === 0) {
    await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
    await waSendReply(waId, `مفيش أقسام مضافة عند ${chosenDoctor} في مادة ${chosenSubject} — أضف القسم من التطبيق الأول.`, env);
    return;
  }

  let chosenSectionFolder = waMatchSectionInList(realSections, parsed?.isResults ? "درجات" : parsed?.section);
  if (!chosenSectionFolder && realSections.length === 1) {
    chosenSectionFolder = realSections[0];
  }
  if (!chosenSectionFolder) {
    await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: { scopeKey: targetScope, subjectName: chosenSubject, doctorName: chosenDoctor, hasPendingFile: true }, env, db, trace });
    return;
  }

  const sectionKind = parsed?.isResults ? "results" : waGuessSectionKind(chosenSectionFolder);
  const cleanExt = ext || waGetExtension(originalName, mimeType);
  const statedNum = parsed?.fileNumber && Number(parsed.fileNumber) > 0 ? Math.floor(Number(parsed.fileNumber)) : null;
  let canonicalName = "";
  if (parsed?.namingMode === "original" && originalName) {
    const safeOrig = String(originalName).replace(/[\\/:*?"<>|]/g, "_").trim();
    canonicalName = /\.[A-Za-z0-9]{1,8}$/.test(safeOrig) ? safeOrig : `${safeOrig}.${cleanExt}`;
  } else if (parsed?.namingMode === "custom" && parsed?.customName) {
    const safeCustom = String(parsed.customName).replace(/[\\/:*?"<>|]/g, "_").trim();
    canonicalName = /\.[A-Za-z0-9]{1,8}$/.test(safeCustom) ? safeCustom : `${safeCustom}.${cleanExt}`;
  } else if (statedNum) {
    canonicalName = waCanonicalFileName(sectionKind, statedNum, cleanExt, description);
  } else if (parsed?.isResults && /ميد|midterm|فاينل|final/i.test(description)) {
    const nextResNum = waCountAndNextNumberForDoctor(rtdb.database, chosenSubject, chosenDoctor, chosenSectionFolder, "results");
    canonicalName = waCanonicalFileName("results", nextResNum, cleanExt, description);
  } else {
    // Never silently invent a name — ask once for a usable file name
    await db
      .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
      .bind(waId, JSON.stringify({ step: "await_description", state: { scopeKey: writeScopeKey, subjectName: chosenSubject, doctorName: chosenDoctor, folderName: chosenSectionFolder }, choices: {} }), Date.now())
      .run();
    if (trace) trace.push({ waId, status: "asked_filename", scopeKey: writeScopeKey, subjectName: chosenSubject });
    await waSendReply(waId, "تحب أرفع الملف بأي اسم؟ (قولي مثلاً: بنفس اسم الملف، أو اكتب الاسم، أو رقم المحاضرة/الشيت).", env);
    return;
  }

  await waStageUploadConfirm({
    waId,
    mediaId,
    mimeType,
    originalName,
    ext: cleanExt,
    scopeKey: writeScopeKey,
    subjectName: chosenSubject,
    doctorName: chosenDoctor,
    folderName: chosenSectionFolder,
    sectionKind,
    canonicalName,
    description,
    db,
    env,
    trace,
  });
}

async function waHandleQueryUsers(scopeKey, allScopes, env) {
  const base = (env.FIREBASE_DB_URL || "https://libirary-b2424-default-rtdb.firebaseio.com").replace(/\/+$/, "");
  const dbToken = await getRtdbAccessToken(env);
  const db = env.CHAT_DB;
  const stuResp = await fetch(`${base}/orvix_students.json?access_token=${encodeURIComponent(dbToken)}`);
  const studentsRaw = stuResp.ok ? ((await stuResp.json()) || {}) : {};
  const counts = {};
  let total = 0;
  for (const stu of Object.values(studentsRaw)) {
    if (!stu || typeof stu !== "object") continue;
    total++;
    const sk = String(stu.scopeKey || "unassigned");
    counts[sk] = (counts[sk] || 0) + 1;
  }
  const d1Admins = db ? await db.prepare("SELECT COUNT(*) as c FROM wa_bindings").first().catch(() => ({ c: 0 })) : { c: 0 };
  if (scopeKey && counts[scopeKey] !== undefined) {
    return `عدد الطلاب المسجلين في ${waScopeArabicName(scopeKey)}: ${counts[scopeKey]} طالب.`;
  }
  const lines = [`إجمالي الطلاب المسجلين: ${total} (وعدد أدمنز البوت: ${d1Admins?.c || 0})`];
  for (const sk of allScopes) {
    if (counts[sk]) {
      lines.push(`- ${waScopeArabicName(sk)}: ${counts[sk]}`);
    }
  }
  return lines.join("\n");
}

async function waHandleQueryFiles(scopeKey, limitN, env) {
  const { rtdb } = await waGetLiveDatabase(scopeKey, env);
  const sName = waScopeArabicName(scopeKey);
  const items = [];
  const walk = (nodes, pathParts) => {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (!n || typeof n !== "object") continue;
      if (n.type === "folder") walk(n.children || [], [...pathParts, waFolderArabicName(n.name)]);
      else items.push({ name: n.name, ts: Number(n.ts || 0), path: pathParts.join(" / ") });
    }
  };
  for (const [sub, subVal] of Object.entries(rtdb.database || {})) {
    const docs = Array.isArray(subVal?.doctors) ? subVal.doctors : [];
    for (const d of docs) {
      if (subVal[d]?.root) walk(subVal[d].root, [sub, d]);
    }
  }
  items.sort((a, b) => b.ts - a.ts);
  const top = items.slice(0, Math.max(1, Math.min(10, limitN || 5)));
  if (top.length === 0) return `مفيش ملفات مرفوعة في ${sName} لحد دلوقتي.`;
  return [`آخر ${top.length} ملفات في ${sName}:`, ...top.map((it, i) => `${i + 1}. ${it.name} (${it.path})`)].join("\n");
}

async function waGetLiveDatabase(scopeKey, env) {
  const canonical = waCanonicalAppScopeKey(scopeKey);
  if (canonical !== scopeKey) {
    const exactRtdb = await getDatabase(scopeKey, env);
    if (exactRtdb && exactRtdb.database && Object.keys(exactRtdb.database).length > 0) {
      return { effectiveScope: scopeKey, rtdb: exactRtdb };
    }
    const canonRtdb = await getDatabase(canonical, env);
    return { effectiveScope: canonical, rtdb: canonRtdb };
  }
  const rtdb = await getDatabase(scopeKey, env);
  return { effectiveScope: scopeKey, rtdb };
}

async function waHandleQueryScope(scopeKey, env) {
  const { rtdb } = await waGetLiveDatabase(scopeKey, env);
  const sName = waScopeArabicName(scopeKey);
  const lines = [`محتويات ${sName}:`];
  for (const [sub, subVal] of Object.entries(rtdb.database || {})) {
    const secCounts = {};
    const countFiles = (nodes, secName) => {
      if (!Array.isArray(nodes)) return;
      for (const n of nodes) {
        if (!n) continue;
        if (n.type === "folder") countFiles(n.children || [], secName || waFolderArabicName(n.name));
        else {
          const k = secName || "عام";
          secCounts[k] = (secCounts[k] || 0) + 1;
        }
      }
    };
    for (const d of (Array.isArray(subVal?.doctors) ? subVal.doctors : [])) {
      if (subVal[d]?.root) countFiles(subVal[d].root, "");
    }
    const summary = Object.entries(secCounts).map(([k, v]) => `${k}: ${v}`).join("، ") || "فاضية";
    lines.push(`- ${sub}: ${summary}`);
  }
  if (lines.length === 1) lines.push("مفيش مواد مضافة لسه.");
  return lines.join("\n");
}

async function processWhatsAppPayload(body, env, trace = null) {
  const db = env.CHAT_DB;
  if (!db) {
    console.error("WA error: CHAT_DB binding missing");
    return;
  }
  await ensureWaTables(db);
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const ch of changes) {
      const value = ch?.value;
      const messages = Array.isArray(value?.messages) ? value.messages : [];
      if (messages.length === 0) continue;

      for (const msg of messages) {
        const waId = String(msg?.from || "").trim();
        const mType = String(msg?.type || "").trim();
        if (!waId || !["text", "interactive", "document", "image", "audio", "video"].includes(mType)) continue;

        try {
          const interactiveReply = msg?.interactive?.button_reply || msg?.interactive?.list_reply || null;
          const interactiveId = interactiveReply ? String(interactiveReply.id || "").trim() : "";
          const textBody = mType === "text"
            ? String(msg?.text?.body || "").trim()
            : (interactiveReply ? String(interactiveReply.title || "").trim() : "");
          console.log("WA msg:", waId, mType, interactiveId || textBody.slice(0, 80));
          const ownerFlag = isOwnerWa(waId, env);

          // 1. Self-service binding codes are OWNER-ONLY
          const scopeBindMatch = textBody.match(/^SCOPE-ADMIN:\s*(.+)$/i);
          if (scopeBindMatch) {
            if (!ownerFlag) {
              await waSendReply(
                waId,
                "أهلاً بيك في ORVIX EDU لهندسة شبرا. الخط ده مخصص لرفع الملفات وإدارة المحتوى للأدمنز المعينين من المالك فقط.",
                env
              );
              continue;
            }
            const rawScope = scopeBindMatch[1].trim();
            const allScopes = await getAllScopeKeys(env);
            const matchedScope = allScopes.find((s) => s.toLowerCase() === rawScope.toLowerCase()) || rawScope;
            await waAddBinding(db, waId, { role: "subject_admin", scopeKey: matchedScope, subjectName: null, doctorName: null, notified: 1 });
            await waLogAudit(db, waId, "owner_bind_scope", matchedScope, {});
            await waSendReply(waId, `تم ربط حسابك على قسم ${waScopeArabicName(matchedScope)}. تقدر تدير القسم وتبعت الملفات والإعلانات مباشرة.`, env);
            continue;
          }

          if (/^GENERAL-ADMIN$/i.test(textBody)) {
            if (!ownerFlag) {
              await waSendReply(
                waId,
                "أهلاً بيك في ORVIX EDU لهندسة شبرا. الخط ده مخصص لرفع الملفات وإدارة المحتوى للأدمنز المعينين من المالك فقط.",
                env
              );
              continue;
            }
            await waAddBinding(db, waId, { role: "general_admin", scopeKey: null, subjectName: null, doctorName: null, notified: 1 });
            await waLogAudit(db, waId, "owner_bind_general", "all", {});
            await waSendReply(waId, "تم ربط حسابك كمالك وأدمن عام على جميع الأقسام في ORVIX EDU.", env);
            continue;
          }

          // 2. Verify bindings (multiple bindings per number supported; Owner always allowed)
          const bindings = await waGetBindings(db, waId, ownerFlag);
          if (!bindings || bindings.length === 0) {
            if (trace) trace.push({ waId, status: "unbound_rejected" });
            await waSendReply(
              waId,
              "الخط ده مخصص لدكاترة وأدمنز التطبيق فقط — اطلب من الأدمن العام يفعّل رقمك وبعدها ارجع تواصل هنا.",
              env
            );
            continue;
          }
          const binding = bindings[0];
          const isGeneral = bindings.some((b) => b.role === "general_admin");

          // Deliver pending binding notification if 24h window was previously closed
          if (bindings.some((b) => b.notified === 0)) {
            const rolesMsg = `تم تعيينك أدمن! دلوقتي إنت أدمن على:\n${waFormatRolesList(bindings)}`;
            const sentOk = await waSendReply(waId, rolesMsg, env);
            if (sentOk) {
              await db.prepare("UPDATE wa_bindings_v2 SET notified=1 WHERE wa_id=?").bind(waId).run().catch(() => { });
            }
            if (trace) trace.push({ waId, status: sentOk ? "pending_binding_notified" : "pending_binding_send_failed", roles: waFormatRolesList(bindings) });
          }

          const allScopes = await getAllScopeKeys(env);
          const allowedScopes = isGeneral
            ? allScopes
            : Array.from(new Set(bindings.map((b) => b.scope_key).filter(Boolean)));
          const userState = await waGetUserState(db, waId);
          const stickyScope = (userState.current_scope_key && allowedScopes.includes(userState.current_scope_key))
            ? userState.current_scope_key
            : ((userState.default_scope_key && allowedScopes.includes(userState.default_scope_key)) ? userState.default_scope_key : null);
          let activeScope = stickyScope || (isGeneral ? (env.DEFAULT_SCOPE_KEY || allScopes[0]) : (allowedScopes[0] || env.DEFAULT_SCOPE_KEY || allScopes[0]));

          // 3. Handle Media Messages (document, image, audio, video)
          if (["document", "image", "audio", "video"].includes(mType)) {
            const pendingFile = await db.prepare("SELECT * FROM wa_pending_files WHERE wa_id=?").bind(waId).first();
            if (mType === "audio") {
              const { bytes, mimeType } = await waFetchMediaBytes(msg.audio.id, env);
              const u8 = new Uint8Array(bytes);
              let bin = "";
              for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
              const b64 = btoa(bin);
              let transcript = "";
              try {
                transcript = await waCallGemini(
                  [
                    { text: "Transcribe this Egyptian Arabic / English staff voice note accurately. Return only the clean transcript text." },
                    { inline_data: { mime_type: String(mimeType).split(";")[0] || "audio/ogg", data: b64 } },
                  ],
                  env,
                  false
                );
              } catch (err) {
                console.error("WA voice transcribe error:", err?.message || err);
                await waSendReply(waId, "معلش معرفتش أسمع الريكورد كويس، ممكن تكتبلي طلبك أو وصف الملف في رسالة نصية؟", env);
                continue;
              }
              if (pendingFile) {
                await waPrepareUploadConfirmation({
                  waId,
                  bindings,
                  scopeKey: pendingFile.scope_key || activeScope,
                  mediaId: pendingFile.media_id,
                  mimeType: pendingFile.mime_type,
                  originalName: pendingFile.original_name,
                  ext: pendingFile.file_ext,
                  description: transcript,
                  env,
                  db,
                  trace,
                });
                continue;
              }
              // Route voice transcript through the text intent router below
              msg._transcribedText = transcript;
            } else {
              const mediaObj = msg[mType] || {};
              const mediaId = String(mediaObj.id || "");
              const mimeType = String(mediaObj.mime_type || "");
              const originalName = String(mediaObj.filename || `${mType}_${Date.now()}`);
              const ext = waGetExtension(originalName, mimeType);
              const caption = String(mediaObj.caption || "").trim();

              // Check if user already settled target section via drill-down (await_description / await_file)
              const existingDrill = await db.prepare("SELECT * FROM wa_pending_actions WHERE wa_id=?").bind(waId).first();
              const drillPayload = existingDrill && existingDrill.action === "drill_down" ? JSON.parse(existingDrill.payload_json || "{}") : null;
              const settledState = drillPayload && (drillPayload.step === "await_description" || drillPayload.step === "await_file") ? drillPayload.state : null;

              if (caption) {
                await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
                await waPrepareUploadConfirmation({ waId, bindings, scopeKey: settledState?.scopeKey || activeScope, mediaId, mimeType, originalName, ext, description: caption, preResolved: settledState, env, db, trace });
              } else if (settledState && drillPayload?.description) {
                await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
                await waPrepareUploadConfirmation({ waId, bindings, scopeKey: settledState.scopeKey, mediaId, mimeType, originalName, ext, description: drillPayload.description, preResolved: settledState, env, db, trace });
              } else {
                await db
                  .prepare(
                    `INSERT INTO wa_pending_files(wa_id, media_id, mime_type, original_name, file_ext, scope_key, created_at)
                     VALUES(?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(wa_id) DO UPDATE SET media_id=excluded.media_id, mime_type=excluded.mime_type, original_name=excluded.original_name, file_ext=excluded.file_ext, scope_key=excluded.scope_key, created_at=excluded.created_at`
                  )
                  .bind(waId, mediaId, mimeType, originalName, ext, settledState?.scopeKey || activeScope, Date.now())
                  .run();
                if (settledState) {
                  await waSendReply(waId, "تم استلام الملف. ابعتلي الوصف (مثلاً: دي المحاضرة رقم 6).", env);
                } else {
                  if (trace) trace.push({ waId, status: "pending_file_saved", originalName, stickyScope: stickyScope || null });
                  await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: { hasPendingFile: true, ...(stickyScope ? { scopeKey: stickyScope } : {}) }, env, db, trace });
                }
              }
              continue;
            }
          }

          // 4. Text / Interactive / Voice Transcript Handling
          const effectiveText = msg._transcribedText || textBody;
          if (!effectiveText && !interactiveId) continue;

          // Load pending action (expires after 5 minutes) & pending file (expires after 10 minutes)
          let pendingFile = await db.prepare("SELECT * FROM wa_pending_files WHERE wa_id=?").bind(waId).first();
          if (pendingFile && (Date.now() - Number(pendingFile.created_at || 0) > 10 * 60 * 1000 || interactiveId === "act:cancel" || /^(إلغاء|الغاء|cancel)$/i.test(effectiveText))) {
            await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
            pendingFile = null;
          }

          let pendingAct = await db.prepare("SELECT * FROM wa_pending_actions WHERE wa_id=?").bind(waId).first();
          if (pendingAct && Date.now() - Number(pendingAct.created_at || 0) > 5 * 60 * 1000) {
            await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
            pendingAct = null;
          }

          // 4A. Handle Interactive Taps or Pending Confirmations / Drill-Down
          if (pendingAct) {
            const p = JSON.parse(pendingAct.payload_json || "{}");
            if (interactiveId === "act:cancel" || /^(إلغاء|الغاء|cancel)$/i.test(effectiveText)) {
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
              await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(waId).run();
              if (trace) trace.push({ waId, status: "pending_cancelled", action: pendingAct.action });
              await waSendReply(waId, "تم الإلغاء.", env);
              continue;
            }

            if (pendingAct.action === "admin_add" && p.step !== "confirm") {
              if (interactiveId && p.choices && p.choices[interactiveId] !== undefined) {
                const chosenVal = p.choices[interactiveId];
                if (chosenVal === "__ALL__") {
                  await waStageAdminAddConfirm({ waId, targetPhone: p.targetPhone, namedScope: null, env, db, trace });
                } else if (p.step === "dept") {
                  await waSendAdminAddScopePicker({ waId, targetPhone: p.targetPhone, allScopes, dept: chosenVal, env, db, trace });
                } else if (p.step === "scope") {
                  await waStageAdminAddConfirm({ waId, targetPhone: p.targetPhone, namedScope: chosenVal, env, db, trace });
                }
                continue;
              }
              if (/^(كل\s*الأقسام|الكل|أدمن\s*عام|عام)$/i.test(effectiveText)) {
                await waStageAdminAddConfirm({ waId, targetPhone: p.targetPhone, namedScope: null, env, db, trace });
                continue;
              }
              const normTxt = waNormAr(effectiveText);
              const matchedScopeTxt = allScopes.find((sk) => waNormAr(waScopeArabicName(sk)) === normTxt)
                || allScopes.find((sk) => normTxt.length >= 4 && waNormAr(waScopeArabicName(sk)).includes(normTxt));
              if (matchedScopeTxt) {
                await waStageAdminAddConfirm({ waId, targetPhone: p.targetPhone, namedScope: matchedScopeTxt, env, db, trace });
                continue;
              }
              const matchedDeptTxt = ["إعدادي", "ميكانيكا", "كهرباء", "اتصالات", "مدني", "عمارة"].find((d) => normTxt.includes(waNormAr(d)));
              if (matchedDeptTxt && p.step === "dept") {
                await waSendAdminAddScopePicker({ waId, targetPhone: p.targetPhone, allScopes, dept: matchedDeptTxt, env, db, trace });
                continue;
              }
              await waSendAdminAddScopePicker({ waId, targetPhone: p.targetPhone, allScopes, dept: p.step === "scope" ? p.dept : null, env, db, trace });
              continue;
            }

            if (pendingAct.action === "drill_down") {
              if (interactiveId && p.choices && p.choices[interactiveId] !== undefined) {
                const chosenVal = p.choices[interactiveId];
                const nextState = { ...(p.state || {}) };
                if (p.step === "dept") nextState.dept = chosenVal;
                else if (p.step === "scope") {
                  nextState.scopeKey = chosenVal;
                  await waSetCurrentScope(db, waId, chosenVal);
                  if (trace) trace.push({ waId, status: "current_scope_set", scopeKey: chosenVal });
                }
                else if (p.step === "subject") nextState.subjectName = chosenVal;
                else if (p.step === "doctor") nextState.doctorName = chosenVal;
                else if (p.step === "section") nextState.folderName = chosenVal;
                if (pendingFile) nextState.hasPendingFile = true;
                await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
                await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: nextState, env, db, trace });
                continue;
              }
              if (p.step === "await_description" && effectiveText) {
                await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
                if (pendingFile) {
                  await waPrepareUploadConfirmation({
                    waId,
                    bindings,
                    scopeKey: p.state?.scopeKey || pendingFile.scope_key || activeScope,
                    mediaId: pendingFile.media_id,
                    mimeType: pendingFile.mime_type,
                    originalName: pendingFile.original_name,
                    ext: pendingFile.file_ext,
                    description: effectiveText,
                    preResolved: p.state,
                    env,
                    db,
                    trace,
                  });
                } else {
                  await db
                    .prepare(`INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at) VALUES(?, 'drill_down', ?, ?) ON CONFLICT(wa_id) DO UPDATE SET action='drill_down', payload_json=excluded.payload_json, created_at=excluded.created_at`)
                    .bind(waId, JSON.stringify({ step: "await_file", state: p.state, description: effectiveText, choices: {} }), Date.now())
                    .run();
                  await waSendReply(waId, "تمام، ابعتلي الملف نفسه دلوقتي وهيتسجل بالوصف ده.", env);
                }
                continue;
              }
              // Typed text override mid-drill-down: abandon drill-down and let fast-path / intent router parse the words!
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
              pendingAct = null;
            }
          }

          // If captionless pendingFile exists and user typed a description directly (not a greeting/scope command), resolve it now
          if (pendingFile && !pendingAct && !waIsGreetingText(effectiveText) && !/سكوب|تغيير|تبديل|الأساسي|الاساسي|الافتراضي|افتراضي/i.test(effectiveText)) {
            await waPrepareUploadConfirmation({
              waId,
              bindings,
              scopeKey: pendingFile.scope_key || activeScope,
              mediaId: pendingFile.media_id,
              mimeType: pendingFile.mime_type,
              originalName: pendingFile.original_name,
              ext: pendingFile.file_ext,
              description: effectiveText,
              env,
              db,
              trace,
            });
            continue;
          }

          if (pendingAct) {
            const p = JSON.parse(pendingAct.payload_json || "{}");
            const isConfirm = interactiveId === "act:confirm" || /^(تأكيد|ابعت|نعم|اه|ايوه)$/i.test(effectiveText);
            if (pendingAct.action === "upload_confirm" && interactiveId === "act:edit") {
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
              await db
                .prepare(`INSERT INTO wa_pending_files(wa_id, media_id, mime_type, original_name, file_ext, scope_key, created_at) VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(wa_id) DO UPDATE SET media_id=excluded.media_id, mime_type=excluded.mime_type, original_name=excluded.original_name, file_ext=excluded.file_ext, scope_key=excluded.scope_key, created_at=excluded.created_at`)
                .bind(waId, p.mediaId, p.mimeType, p.originalName, p.ext, p.scopeKey, Date.now())
                .run();
              await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: { scopeKey: p.scopeKey, subjectName: p.subjectName, doctorName: p.doctorName, hasPendingFile: true }, env, db, trace });
              continue;
            }
            if (pendingAct.action === "upload_confirm" && isConfirm) {
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
              await waSetCurrentScope(db, waId, p.scopeKey);
              const { bytes, mimeType: realMime } = await waFetchMediaBytes(p.mediaId, env);
              const stored = await waStoreFileToDriveAndRtdb(
                {
                  scopeKey: p.scopeKey,
                  subjectName: p.subjectName,
                  doctorName: p.doctorName,
                  folderName: p.folderName,
                  sectionKind: p.sectionKind,
                  canonicalName: p.canonicalName,
                  description: p.description,
                  originalName: p.originalName,
                  ext: p.ext,
                  bytes,
                  mimeType: realMime || p.mimeType,
                  waId,
                  db,
                },
                env
              );
              if (trace) trace.push({ waId, status: "pending_confirmed", action: "upload_confirm", canonicalName: stored.canonicalName });
              await waSendReply(
                waId,
                `تم رفع ${stored.canonicalName} في ${waScopeArabicName(p.scopeKey)} > ${stored.chosenSubject} > ${stored.chosenDoctor} > ${waFolderArabicName(stored.folderName)}.`,
                env
              );
              continue;
            }
            if (pendingAct.action === "admin_add") {
              if (!isConfirm) {
                if (/(لا|لأ|مش\s*كل|قسم\s*واحد|سكوب\s*واحد|اختيار|اختيارات|القائمة|قائمة|اختار|هات|وريني|غير|تعديل)/i.test(effectiveText)) {
                  await waSendAdminAddScopePicker({ waId, targetPhone: p.targetPhone, allScopes, env, db, trace });
                  continue;
                }
                const normTxt = waNormAr(effectiveText);
                const matchedScopeTxt = allScopes.find((sk) => waNormAr(waScopeArabicName(sk)) === normTxt)
                  || allScopes.find((sk) => normTxt.length >= 4 && waNormAr(waScopeArabicName(sk)).includes(normTxt));
                if (matchedScopeTxt) {
                  await waStageAdminAddConfirm({ waId, targetPhone: p.targetPhone, namedScope: matchedScopeTxt, env, db, trace });
                  continue;
                }
                await waSendAdminAddScopePicker({ waId, targetPhone: p.targetPhone, allScopes, env, db, trace });
                continue;
              }
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
              if (!isOwnerWa(waId, env)) {
                await waLogAudit(db, waId, "admin_add_refused", p.targetPhone || "", { reason: "not_owner" });
                await waSendReply(waId, "تعيين أو إزالة الأدمنز مسموح للمالك فقط.", env);
                continue;
              }
              await waAddBinding(db, p.targetPhone, {
                role: p.roleToAssign,
                scopeKey: p.namedScope || null,
                subjectName: p.subjectName || null,
                doctorName: p.doctorName || null,
                notified: 0,
              });
              await waLogAudit(db, waId, "admin_add", p.targetPhone, {
                role: p.roleToAssign,
                scopeKey: p.namedScope || null,
                subjectName: p.subjectName || null,
                doctorName: p.doctorName || null,
              });
              const labelAr = p.scopeLabel || (p.namedScope ? waScopeArabicName(p.namedScope) : "كل الأقسام");
              if (trace) trace.push({ waId, status: "pending_confirmed", action: "admin_add", targetPhone: p.targetPhone, roleToAssign: p.roleToAssign, namedScope: p.namedScope || null, scopeLabel: labelAr, notified: 0 });
              await waSendReply(waId, `تم تعيين الرقم ${p.targetPhone} أدمن على ${labelAr}. هيتفعل تلقائياً أول ما يبعت للبوت.`, env);
              continue;
            }
            if (pendingAct.action === "broadcast" && isConfirm) {
              let sentTotal = 0;
              const targets = Array.isArray(p.scopes) ? p.scopes : [activeScope];
              for (const sk of targets) {
                const r = await sendFcmAll("📣 إعلان من الإدارة", p.body, sk, env, { type: "announcement" });
                sentTotal += Number(r?.success || 0);
              }
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
              await waLogAudit(db, waId, "broadcast", targets.join(","), { body: p.body, sentTotal });
              if (trace) trace.push({ waId, status: "pending_confirmed", action: "broadcast", sentTotal });
              await waSendReply(waId, `تم إرسال الإشعار إلى ${targets.length} قسم (${sentTotal} جهاز).`, env);
              continue;
            }
            if ((pendingAct.action === "delete" || pendingAct.action === "move") && isConfirm) {
              const botFile = await db.prepare("SELECT * FROM wa_bot_files WHERE id=? AND (deleted_at IS NULL OR deleted_at = 0)").bind(p.botFileId).first();
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
              if (!botFile) {
                await waSendReply(waId, "الملف ده مش موجود في سجلات البوت حالياً.", env);
                continue;
              }
              if (pendingAct.action === "delete") {
                await waExecuteFileDelete(botFile, env, db, waId);
                if (trace) trace.push({ waId, status: "pending_confirmed", action: "soft_delete", fileName: botFile.file_name });
                await waSendReply(waId, `تم حذف الملف ${botFile.file_name} من التطبيق (حذف مؤقت — المالك يقدر يرجّعه من سجل التدقيق).`, env);
              } else {
                const mv = await waExecuteFileMove(botFile, p.targetScope, p.targetSection, env, db, waId, {
                  targetSubject: p.targetSubject,
                  targetDoctor: p.targetDoctor,
                  targetFolderName: p.targetFolderName,
                  newFileName: p.newFileName,
                });
                if (trace) trace.push({ waId, status: "pending_confirmed", action: "move", newFileName: mv.newFileName });
                await waSendReply(waId, `تم نقل الملف باسم ${mv.newFileName} إلى ${waScopeArabicName(p.targetScope)} > ${mv.targetSubject} > ${mv.targetFolderName}.`, env);
              }
              continue;
            }
            await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(waId).run();
          }

          // 4C. Greeting fast-path + Bare-phone fast-path + Free-form Gemini Intent Router
          if (isOwnerWa(waId, env) && !pendingFile && /^(?:\+?20|0020|0)?1[0125]\d{8}$|^\d{10,15}$/.test(effectiveText.trim())) {
            const targetPhone = normalizeWaPhone(effectiveText.trim());
            await waSendAdminAddScopePicker({ waId, targetPhone, allScopes, env, db, trace });
            continue;
          }
          if (waIsGreetingText(effectiveText)) {
            await waHandleGreeting({ waId, bindings, allScopes, userState, env, db, trace });
            continue;
          }

          const botFiles = await db
            .prepare("SELECT file_name, scope_key, section_kind, subject_name FROM wa_bot_files WHERE scope_key=? AND (deleted_at IS NULL OR deleted_at = 0) ORDER BY created_at DESC LIMIT 10")
            .bind(activeScope)
            .all()
            .then((r) => r.results || [])
            .catch(() => []);

          const rtdbCur = await getDatabase(activeScope, env);
          const curTree = waBuildScopeTree(rtdbCur);
          const curSubjects = Object.keys(curTree);
          const scopeDisplayList = allScopes.map((s) => ({ key: s, name: waScopeArabicName(s) }));
          let intent = null;
          try {
            intent = await waCallGemini(
              [
                {
                  text: `Extract the admin's intent from this message.
Sender isOwner: ${ownerFlag}, role: ${binding.role}, activeScopeKey: "${activeScope}" (${waScopeArabicName(activeScope)}), boundSubject: ${JSON.stringify(binding.subject_name || null)}, boundDoctor: ${JSON.stringify(binding.doctor_name || null)}.
Available scopes (map user's Arabic/English wording to "key", NEVER show "key" in clarify): ${JSON.stringify(scopeDisplayList)}.
Active scope tree { subject: { doctor: [sections] } }: ${JSON.stringify(curTree)}.
Recent bot-uploaded files in activeScope: ${JSON.stringify(botFiles)}.
Message: "${effectiveText}"

Allowed actions: "greeting", "change_scope", "set_default_scope", "upload", "move", "rename", "renumber", "delete", "broadcast", "query_users", "query_files", "query_scope", "admin_add", "admin_remove", "create_subject", "help", "unknown".
Rules:
- Any greeting, salutation, or typo of a greeting (مرحبا، أهلا، أهلين، السلام عليكم، صباح الخير، مساء الخير، هاي، hello، hi، hey، etc.) MUST use action="greeting" (NEVER "unknown").
- Any request to switch/change scope (غير السكوب، تغيير، عايز أروح لسكوب تاني، هنروح لسكوب تاني، حتى لو في أخطاء إملائية) MUST use action="change_scope".
- Any request to make a scope their personal default (خلي السكوب ده الأساسي، ثبت القسم ده، الافتراضي) MUST use action="set_default_scope".
- NEVER invent or guess a phone number in "target" if the user did not type digits in Message.
- NEVER put internal keys with underscores (like ميكانيكا__second__term2) or English section keys in "clarify"; always use the Arabic "name".
- For admin_add/move, extract "subject" (from tree or null) and "doctor" (doctor name mentioned or null).
Return ONLY valid JSON:
{
  "action": "...",
  "scope": "<matching scopeKey from Available scopes, or 'ALL' for all scopes, or null>",
  "scopes": ["<optional array of matching scopeKeys if multiple scopes named>"],
  "subject": "<matching subject name or null>",
  "doctor": "<doctor name if mentioned or null>",
  "section": "<section name or 'lecture'|'sheet'|'section'|'results'|null>",
  "target": "<filename, phone number, or null>",
  "params": { "newName": string|null, "number": number|null, "message": string|null, "limit": number|null, "allScopes": boolean },
  "clarify": "<if scope/section/target is ambiguous, ONE short Egyptian-Arabic question; otherwise null>"
}`,
                },
              ],
              env,
              true
            );
          } catch (err) {
            console.error("WA Gemini intent error:", err?.message || err);
            if (trace) trace.push({ waId, status: "gemini_error", error: String(err?.message || err) });
            await waSendReply(waId, "معلش في مشكلة مؤقتة في فهم الرسالة، ممكن توضح طلبك تاني باختصار؟", env);
            continue;
          }

          const action = String(intent?.action || "unknown").toLowerCase();
          console.log("WA intent:", waId, action, JSON.stringify({ scope: intent?.scope, section: intent?.section, target: intent?.target }));
          if (trace) trace.push({ waId, action, intent });
          if (intent?.clarify && !["greeting", "change_scope", "set_default_scope", "create_subject", "admin_add", "admin_remove", "query_users", "query_files", "query_scope", "help"].includes(action)) {
            await waSendReply(waId, intent.clarify, env);
            continue;
          }

          // Resolve scope if specified (enforce role boundary for non-general admins)
          let targetScope = activeScope;
          if (intent?.scope && intent.scope !== "ALL") {
            const matched = allScopes.find((s) => s.toLowerCase() === String(intent.scope).toLowerCase());
            if (matched) {
              const allowedCanon = allowedScopes.map(waCanonicalAppScopeKey);
              if (!isGeneral && !allowedScopes.includes(matched) && !allowedCanon.includes(waCanonicalAppScopeKey(matched))) {
                if (trace) trace.push({ waId, status: "binding_refused", reason: "scope_mismatch", requested: matched });
                await waSendReply(waId, `معلش، صلاحيتك مقتصرة على: ${waFormatRolesList(bindings)} بس. مقدرش أنفذ طلب بره قسمك.`, env);
                continue;
              }
              targetScope = matched;
            }
          }
          if (!isGeneral && intent?.subject && !["admin_add", "admin_remove"].includes(action)) {
            const checkRtdb = targetScope === activeScope ? rtdbCur : (await waGetLiveDatabase(targetScope, env)).rtdb;
            const checkTree = waBuildScopeTree(checkRtdb);
            const { subjects: allowedSubs } = waComputeAllowedForScope(bindings, targetScope, checkTree);
            const reqSub = Object.keys(checkTree).find((s) => waNormAr(s) === waNormAr(intent.subject) || waNormAr(s).includes(waNormAr(intent.subject)));
            if (reqSub && !allowedSubs.includes(reqSub)) {
              if (trace) trace.push({ waId, status: "binding_refused", reason: "subject_mismatch", requested: reqSub });
              await waSendReply(waId, `معلش، صلاحيتك مقتصرة على: ${waFormatRolesList(bindings)} بس. مقدرش أنفذ طلب في مادة ${reqSub}.`, env);
              continue;
            }
          }

          // Execute by action
          if (action === "admin_add" || action === "admin_remove") {
            // HARD OWNER RAIL before any D1 write
            if (!isOwnerWa(waId, env)) {
              await waLogAudit(db, waId, `${action}_refused`, intent?.target || "", { reason: "not_owner" });
              await waSendReply(waId, "تعيين أو إزالة الأدمنز مسموح للمالك فقط.", env);
              continue;
            }
            // Require explicit phone number typed by the user in the same message — NEVER guess/invent
            const explicitPhoneMatch = effectiveText.match(/(?:\+?20|0020|0)?1[0125]\d{8}\b|\b\d{10,15}\b/);
            const targetPhone = explicitPhoneMatch ? normalizeWaPhone(explicitPhoneMatch[0]) : "";
            if (!targetPhone || targetPhone.length < 10) {
              if (trace) trace.push({ waId, status: "asked_phone", action });
              await waSendReply(waId, "من فضلك ابعت رقم الموبايل بالكامل اللي عايز تضيفه أو تشيله من الأدمنز.", env);
              continue;
            }
            if (action === "admin_add") {
              const namedScope = (intent?.scope && intent.scope !== "ALL") ? allScopes.find((s) => s.toLowerCase() === String(intent.scope).toLowerCase()) : null;
              const explicitAllScopes = intent?.scope === "ALL" && /(كل\s*(?:الأقسام|السكوبات)|أدمن\s*عام|عام)/i.test(effectiveText);
              if (!namedScope && !explicitAllScopes) {
                await waSendAdminAddScopePicker({ waId, targetPhone, allScopes, env, db, trace });
                continue;
              }
              let matchedSubject = null;
              let matchedDoctor = null;
              if (namedScope && (intent?.subject || intent?.doctor)) {
                const bindRtdb = namedScope === activeScope ? rtdbCur : await getDatabase(namedScope, env);
                const bindTree = waBuildScopeTree(bindRtdb);
                const bindSubs = Object.keys(bindTree);
                if (intent?.subject) {
                  matchedSubject = bindSubs.find((s) => s.toLowerCase() === String(intent.subject).trim().toLowerCase())
                    || bindSubs.find((s) => s.toLowerCase().includes(String(intent.subject).trim().toLowerCase()) || String(intent.subject).trim().toLowerCase().includes(s.toLowerCase()))
                    || null;
                  if (!matchedSubject) {
                    await waSendReply(waId, `المادة دي مش موجودة في هيكل ${waScopeArabicName(namedScope)}.`, env);
                    continue;
                  }
                }
                if (intent?.doctor) {
                  const subDocs = matchedSubject ? Object.keys(bindTree[matchedSubject] || {}) : [];
                  matchedDoctor = waMatchDoctorInList(subDocs, intent.doctor);
                  if (!matchedDoctor) {
                    await waSendReply(waId, `الدكتور ده مش موجود في مادة ${matchedSubject || ""} — أضفه من التطبيق الأول.`, env);
                    continue;
                  }
                }
              }
              await waStageAdminAddConfirm({ waId, targetPhone, namedScope, matchedSubject, matchedDoctor, env, db, trace });
            } else {
              await db.prepare("DELETE FROM wa_bindings_v2 WHERE wa_id=?").bind(targetPhone).run();
              await db.prepare("DELETE FROM wa_bindings WHERE wa_id=?").bind(targetPhone).run();
              await db.prepare("DELETE FROM wa_pending_files WHERE wa_id=?").bind(targetPhone).run();
              await db.prepare("DELETE FROM wa_pending_actions WHERE wa_id=?").bind(targetPhone).run();
              await waLogAudit(db, waId, "admin_remove", targetPhone, {});
              await waSendReply(targetPhone, "تم إلغاء صلاحية الأدمن لحسابك في ORVIX EDU.", env);
              await waSendReply(waId, `تم إزالة صلاحية الأدمن من الرقم ${targetPhone}.`, env);
            }
            continue;
          }

          if (action === "create_subject") {
            if (trace) trace.push({ waId, status: "create_subject_refused" });
            await waSendReply(waId, "إضافة المواد الجديدة بتتعمل من التطبيق نفسه مش من واتساب — ضيف المادة من لوحة الإدارة في التطبيق وهتظهرلك هنا علطول.", env);
            continue;
          }

          if (action === "change_scope") {
            await waSetCurrentScope(db, waId, null);
            if (trace) trace.push({ waId, status: "change_scope_picker" });
            await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: {}, env, db, trace });
            continue;
          }

          if (action === "set_default_scope") {
            const defTarget = (intent?.scope && intent.scope !== "ALL" && allowedScopes.includes(targetScope))
              ? targetScope
              : (stickyScope || (allowedScopes.length === 1 ? allowedScopes[0] : null));
            if (!defTarget) {
              await waSendReply(waId, "اختار السكوب الأول وبعدين قولي أخليه الأساسي.", env);
              await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: {}, env, db, trace });
              continue;
            }
            await waSetDefaultScope(db, waId, defTarget);
            if (trace) trace.push({ waId, status: "default_scope_set", scopeKey: defTarget });
            await waSendReply(waId, `تمام، خليت ${waScopeArabicName(defTarget)} هو السكوب الأساسي بتاعك. تقدر تغيره في أي وقت.`, env);
            continue;
          }

          if (action === "upload") {
            if (pendingFile) {
              await waPrepareUploadConfirmation({
                waId,
                bindings,
                scopeKey: pendingFile.scope_key || activeScope,
                mediaId: pendingFile.media_id,
                mimeType: pendingFile.mime_type,
                originalName: pendingFile.original_name,
                ext: pendingFile.file_ext,
                description: effectiveText,
                env,
                db,
                trace,
              });
              continue;
            }
            await waStartOrAdvanceDrillDown({ waId, bindings, allScopes, state: stickyScope ? { scopeKey: stickyScope } : {}, env, db, trace });
            continue;
          }

          if (action === "rename" || action === "renumber") {
            const botFile = await waResolveBotFile(db, targetScope, intent?.target);
            if (!botFile) {
              await waLogAudit(db, waId, `${action}_refused`, intent?.target || targetScope, { reason: "not_bot_file" });
              await waSendReply(waId, "مقدرش أعدل الملف ده لأنه مش من الملفات اللي البوت رفعها، أو مش لاقي الملف بالاسم ده.", env);
              continue;
            }
            const ext = waGetExtension(botFile.file_name, "");
            let newName = intent?.params?.newName ? String(intent.params.newName).trim() : "";
            if (action === "renumber" && intent?.params?.number) {
              const { prefix } = waSectionMeta(botFile.section_kind);
              newName = `${prefix} ${Number(intent.params.number)}.${ext}`;
            } else if (newName && !/\.[A-Za-z0-9]{1,8}$/.test(newName)) {
              newName = `${newName}.${ext}`;
            }
            if (!newName) {
              await waSendReply(waId, "ممكن تكتبلي الاسم أو الرقم الجديد للملف؟", env);
              continue;
            }
            await waExecuteFileRenameOrRenumber(botFile, newName, env, db, waId);
            await waSendReply(waId, `تم تعديل اسم الملف من ${botFile.file_name} إلى ${newName}.`, env);
            continue;
          }

          if (action === "delete" || action === "move") {
            const botFile = await waResolveBotFile(db, targetScope, intent?.target);
            if (!botFile) {
              await waLogAudit(db, waId, `${action}_refused`, intent?.target || targetScope, { reason: "not_bot_file" });
              await waSendReply(waId, "الملف ده مرفوع قبل البوت أو مش موجود في سجل البوت، ومقدرش أعدله أو أمسحه من واتساب.", env);
              continue;
            }
            if (action === "delete") {
              await db
                .prepare(
                  `INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at)
                   VALUES(?, 'delete', ?, ?)
                   ON CONFLICT(wa_id) DO UPDATE SET action='delete', payload_json=excluded.payload_json, created_at=excluded.created_at`
                )
                .bind(waId, JSON.stringify({ botFileId: botFile.id }), Date.now())
                .run();
              if (trace) trace.push({ waId, status: "awaiting_confirm", action: "delete", fileName: botFile.file_name });
              await waSendInteractive({
                to: waId,
                bodyText: `متأكد إنك عايز تحذف ${botFile.file_name} من ${waScopeArabicName(botFile.scope_key)}؟`,
                options: [{ id: "act:confirm", title: "تأكيد" }, { id: "act:cancel", title: "إلغاء" }],
                env,
                trace,
              });
            } else {
              const dstScope = targetScope || botFile.scope_key;
              const dstRtdb = dstScope === activeScope ? rtdbCur : await getDatabase(dstScope, env);
              const dstTree = waBuildScopeTree(dstRtdb);
              const dstSubs = Object.keys(dstTree);
              const dstSubject = (intent?.subject && dstSubs.find((s) => s.toLowerCase() === String(intent.subject).toLowerCase()))
                || (dstSubs.includes(botFile.subject_name) ? botFile.subject_name : dstSubs[0]);
              const dstDocs = Object.keys(dstTree[dstSubject] || {});
              let dstDoctor = (intent?.doctor && waMatchDoctorInList(dstDocs, intent.doctor))
                || (dstDocs.includes(botFile.doctor_name) ? botFile.doctor_name : dstDocs[0]);
              if (!dstDoctor && ownerFlag && intent?.doctor) {
                const rawD = String(intent.doctor).trim();
                dstDoctor = rawD.startsWith("د/") ? rawD : `د/${rawD}`;
              }
              const dstSections = dstTree[dstSubject]?.[dstDoctor] || [];
              let dstFolderName = waMatchSectionInList(dstSections, intent?.section)
                || waMatchSectionInList(dstSections, botFile.folder_name)
                || dstSections[0];
              if (!dstFolderName && ownerFlag && intent?.section) {
                const sRaw = String(intent.section).trim();
                dstFolderName = /محاضر|lect/i.test(sRaw) ? "محاضرات" : (/شيت|sheet/i.test(sRaw) ? "شيتات" : (/سكشن|sect/i.test(sRaw) ? "سكاشن" : sRaw));
              }
              if (!dstSubject || !dstDoctor || !dstFolderName) {
                await waSendReply(waId, "التعديل ده مش متاح من واتساب — التغييرات اللي بره هيكل المواد والدكاترة بتتعمل يدوي من التطبيق.", env);
                continue;
              }
              const dstSectionKind = waGuessSectionKind(dstFolderName);
              const ext = waGetExtension(botFile.file_name, "");
              const newFileName = intent?.params?.newName
                ? (/\.[A-Za-z0-9]{1,8}$/.test(intent.params.newName) ? intent.params.newName : `${intent.params.newName}.${ext}`)
                : (intent?.params?.number ? waCanonicalFileName(dstSectionKind, Number(intent.params.number), ext, botFile.description) : null);
              await db
                .prepare(
                  `INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at)
                   VALUES(?, 'move', ?, ?)
                   ON CONFLICT(wa_id) DO UPDATE SET action='move', payload_json=excluded.payload_json, created_at=excluded.created_at`
                )
                .bind(
                  waId,
                  JSON.stringify({
                    botFileId: botFile.id,
                    targetScope: dstScope,
                    targetSubject: dstSubject,
                    targetDoctor: dstDoctor,
                    targetFolderName: dstFolderName,
                    targetSection: dstSectionKind,
                    newFileName,
                  }),
                  Date.now()
                )
                .run();
              if (trace) trace.push({ waId, status: "awaiting_confirm", action: "move", fileName: botFile.file_name });
              await waSendInteractive({
                to: waId,
                bodyText: `تحب أنقل ${botFile.file_name} إلى ${waScopeArabicName(dstScope)} > ${dstSubject} > ${dstDoctor} > ${waFolderArabicName(dstFolderName)}؟`,
                options: [{ id: "act:confirm", title: "تأكيد" }, { id: "act:cancel", title: "إلغاء" }],
                env,
                trace,
              });
            }
            continue;
          }

          if (action === "broadcast") {
            const msgText = String(intent?.params?.message || effectiveText).trim();
            const isAll = intent?.scope === "ALL" || intent?.params?.allScopes === true || /كل الناس|كل السكوبات|جميع الأقسام/i.test(effectiveText);
            const namedScopes = Array.isArray(intent?.scopes)
              ? intent.scopes.map((s) => allScopes.find((a) => a.toLowerCase() === String(s).toLowerCase())).filter(Boolean)
              : [];
            const targetScopes = isAll
              ? (isGeneral ? allScopes : allowedScopes)
              : (namedScopes.length > 0 ? namedScopes.filter((s) => isGeneral || allowedScopes.includes(s)) : [targetScope]);
            await db
              .prepare(
                `INSERT INTO wa_pending_actions(wa_id, action, payload_json, created_at)
                 VALUES(?, 'broadcast', ?, ?)
                 ON CONFLICT(wa_id) DO UPDATE SET action='broadcast', payload_json=excluded.payload_json, created_at=excluded.created_at`
              )
              .bind(waId, JSON.stringify({ scopes: targetScopes, body: msgText }), Date.now())
              .run();
            const targetLabel = isAll ? `كل الأقسام (${targetScopes.length})` : targetScopes.map(waScopeArabicName).join("، ");
            if (trace) trace.push({ waId, status: "awaiting_confirm", action: "broadcast", targetLabel });
            await waSendInteractive({
              to: waId,
              bodyText: `الرسالة: "${msgText}"\nالهدف: ${targetLabel}`,
              options: [{ id: "act:confirm", title: "تأكيد" }, { id: "act:cancel", title: "إلغاء" }],
              env,
              trace,
            });
            continue;
          }

          if (action === "query_users") {
            const qScope = (intent?.scope && intent.scope !== "ALL") ? targetScope : null;
            const out = await waHandleQueryUsers(qScope, allScopes, env);
            await waLogAudit(db, waId, "query_users", qScope || "all", { summary: out.slice(0, 120) });
            await waSendReply(waId, out, env);
            continue;
          }

          if (action === "query_files") {
            const out = await waHandleQueryFiles(targetScope, intent?.params?.limit || 5, env);
            await waLogAudit(db, waId, "query_files", targetScope, { summary: out.slice(0, 120) });
            await waSendReply(waId, out, env);
            continue;
          }

          if (action === "query_scope") {
            const out = await waHandleQueryScope(targetScope, env);
            await waLogAudit(db, waId, "query_scope", targetScope, { summary: out.slice(0, 120) });
            console.log("WA query_scope:", waId, targetScope, out.replace(/\n/g, " | "));
            if (trace) trace.push({ waId, status: "query_scope_result", scopeKey: targetScope, out });
            await waSendReply(waId, out, env);
            continue;
          }

          if (action === "greeting" || action === "help") {
            await waHandleGreeting({ waId, bindings, allScopes, userState, env, db, trace });
            continue;
          }

          await waSendReply(
            waId,
            "الطلب ده مش متاح حالياً في البوت. أقدر أساعدك في رفع الملفات والدرجات، تعديل أو نقل أو مسح ملفات البوت، إرسال الإشعارات، ومعرفة عدد الطلاب وآخر الملفات.",
            env
          );
        } catch (msgErr) {
          console.error("WA message processing error:", msgErr?.message || msgErr);
          if (trace) trace.push({ waId, status: "msg_error", error: String(msgErr?.message || msgErr) });
          await waSendReply(waId, "حصل خطأ غير متوقع أثناء معالجة الرسالة، جرب تاني من فضلك.", env).catch(() => { });
        }
      }
    }
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    try {
      const url = new URL(request.url);
      const path = url.pathname;

      if (path === "/health" && request.method === "GET") {
        return jsonResponse(request, { status: "ok", service: "UniBot Worker API" });
      }
      if (path === "/whatsapp/webhook" && request.method === "GET") {
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge") || "";
        const expected = String(env.WHATSAPP_VERIFY_TOKEN || "").trim();
        if (mode === "subscribe" && expected && token === expected) {
          return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
        }
        return new Response("Forbidden", { status: 403 });
      }
      if (path === "/whatsapp/webhook" && request.method === "POST") {
        try {
          const body = await request.json().catch(() => ({}));
          if (request.headers.get("x-wa-sync") === "1") {
            const trace = [];
            await processWhatsAppPayload(body, env, trace);
            return jsonResponse(request, { ok: true, trace });
          }
          if (ctx && typeof ctx.waitUntil === "function") {
            ctx.waitUntil(
              processWhatsAppPayload(body, env).catch((err) => console.error("WA waitUntil error:", err))
            );
          } else {
            await processWhatsAppPayload(body, env).catch((err) => console.error("WA inline error:", err));
          }
        } catch (err) {
          console.error("WA POST parse error:", err);
          if (request.headers.get("x-wa-sync") === "1") {
            return jsonResponse(request, { ok: false, error: String(err?.message || err) }, 500);
          }
        }
        return new Response("OK", { status: 200 });
      }
      if (path === "/app-version" && request.method === "GET") {
        return await handleAppVersionGet(request, env);
      }
      if (path === "/admin/publish-update" && request.method === "POST") {
        return await handlePublishUpdate(request, env);
      }
      if (path === "/send-otp" && request.method === "POST") {
        return await handleSendOtp(request, env);
      }
      if (path === "/verify-otp" && request.method === "POST") {
        return await handleVerifyOtp(request, env);
      }
      if (path === "/auth/register" && request.method === "POST") {
        return await handleAuthRegister(request, env);
      }
      if (path === "/auth/login" && request.method === "POST") {
        return await handleAuthLogin(request, env);
      }
      if (path === "/auth/update-profile" && request.method === "POST") {
        return await handleAuthUpdateProfile(request, env);
      }
      if (path === "/admin/users" && request.method === "POST") {
        return await handleAdminUsers(request, env);
      }
      if (path === "/debug/tokens" && request.method === "GET") {
        return await handleDebugTokens(request, env);
      }
      if (path === "/debug/drive-tree" && request.method === "GET") {
        const accessToken = await getDriveAccessToken(env);
        const rootId = url.searchParams.get("folderId") || env.DRIVE_FOLDER_ID || "1T0MwUb-dc3UN3hMjrio1GVT6lm1mQl4Q";
        const q = encodeURIComponent(`'${rootId}' in parents and trashed=false`);
        const resp = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,webViewLink)&pageSize=100`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const data = await resp.json();
        return jsonResponse(request, { ok: true, folderId: rootId, files: data.files || [] });
      }
      if (path === "/admin/permissions" && request.method === "POST") {
        return await handleAdminPermissions(request, env);
      }
      if (path === "/admin/config" && request.method === "POST") {
        return await handleAdminConfigSave(request, env);
      }
      if (path === "/admin/cleanup-scopes" && request.method === "POST") {
        return await handleAdminCleanupScopes(request, env);
      }
      if (path === "/admin/drive-canonicalize" && request.method === "POST") {
        return await handleAdminDriveCanonicalize(request, env);
      }
      if (path === "/vote-poll" && request.method === "POST") {
        return await handleVotePoll(request, env);
      }
      if (path === "/admin/grades" && request.method === "POST") {
        return await handleAdminGrades(request, env);
      }
      if (path === "/admin/audit" && request.method === "POST") {
        return await handleAdminAudit(request, env);
      }
      if (path === "/admin/wa-bindings" && request.method === "POST") {
        return await handleAdminWaBindings(request, env);
      }
      if (path === "/send-notification" && request.method === "POST") {
        return await handleSendNotification(request, env);
      }
      if (path === "/register-token" && request.method === "POST") {
        return await handleRegisterToken(request, env);
      }
      if (path === "/upload-file" && request.method === "POST") {
        return await handleUploadFile(request, env);
      }
      if (path === "/transcribe" && request.method === "POST") {
        return await handleTranscribe(request, env);
      }
      if (path === "/summarize" && request.method === "POST") {
        return await handleSummarize(request, env);
      }
      if (path === "/chat" && request.method === "POST") {
        return await handleAiChat(request, env);
      }
      if (path.startsWith("/chat/")) {
        return await handleChatRoutes(request, url, env);
      }

      return jsonResponse(request, { error: "Not found" }, 404);
    } catch (err) {
      return jsonResponse(request, { error: err?.message || String(err) }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduledWatchers(env));
  },
};
