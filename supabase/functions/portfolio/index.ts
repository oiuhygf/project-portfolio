const corsHeaders = (origin: string, allowed: string) => ({
  "Access-Control-Allow-Origin": origin === allowed ? origin : "null",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer"
});

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });
}
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function hmacKey(secret: string) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signSession(secret: string): Promise<string> {
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify({ scope: "team", exp: Math.floor(Date.now() / 1000) + 86400 })));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}
async function validSession(request: Request, secret: string): Promise<boolean> {
  const match = (request.headers.get("Authorization") || "").match(/^Bearer ([A-Za-z0-9_.-]+)$/);
  if (!match || secret.length < 32) return false;
  const [payload, signature, extra] = match[1].split(".");
  if (!payload || !signature || extra !== undefined) return false;
  try {
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromBase64Url(signature), new TextEncoder().encode(payload));
    if (!valid) return false;
    const data = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    return data.scope === "team" && Number.isInteger(data.exp) && data.exp > Math.floor(Date.now() / 1000);
  } catch { return false; }
}
function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a), right = new TextEncoder().encode(b);
  let difference = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) difference |= (left[i] || 0) ^ (right[i] || 0);
  return difference === 0;
}

function cleanProject(input: any) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("سجل المشروع غير صالح.");
  const name = String(input.name ?? "").trim().replace(/\s+/g, " ");
  const numeric = (key: string, integer = false, min: number | null = null) => {
    const value = input[key];
    if (value === null || value === undefined || value === "") return null;
    if (typeof value !== "number" || !Number.isFinite(value) || (integer && !Number.isInteger(value)) || (min !== null && value < min)) throw new Error(`قيمة غير صالحة للحقل ${key}.`);
    return value;
  };
  const projectId = numeric("projectId", true, 1);
  if (projectId === null || !name) throw new Error("رقم المشروع واسمه مطلوبان.");
  return {
    projectId, name,
    landArea: numeric("landArea", false, 0),
    floors: numeric("floors", true, 0),
    buildingArea: numeric("buildingArea", false, 0),
    contractValue: numeric("contractValue", false, 0),
    constructionCost: numeric("constructionCost", false, 0),
    progress: numeric("progress", false, 0),
    additionalDisclosure: numeric("additionalDisclosure"),
    sourceRow: numeric("sourceRow", true, 1)
  };
}

async function rpc(env: any, functionName: string, args: Record<string, unknown> = {}) {
  const base = String(env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  const serverKey = env.get("SUPABASE_SERVER_KEY") || env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!base || !serverKey) return { failure: true, status: 503, error: "لم تُضبط إعدادات قاعدة البيانات في Supabase بعد." };
  const headers: Record<string, string> = { "apikey": serverKey, "Content-Type": "application/json", "Accept": "application/json" };
  // Legacy service_role keys are JWTs and need the Authorization header. New sb_secret keys do not.
  if (serverKey.startsWith("eyJ")) headers["Authorization"] = `Bearer ${serverKey}`;
  let response: Response;
  try {
    response = await fetch(`${base}/rest/v1/rpc/${functionName}`, { method: "POST", headers, body: JSON.stringify(args) });
  } catch {
    return { failure: true, status: 503, error: "تعذر الاتصال بقاعدة البيانات." };
  }
  const text = await response.text();
  let result: any = {};
  try { result = text ? JSON.parse(text) : {}; } catch { }
  if (!response.ok) {
    console.error("Supabase RPC failed:", functionName, response.status);
    return { failure: true, status: 503, error: "تعذر تنفيذ العملية على قاعدة البيانات. تحقق من إعدادات Supabase." };
  }
  return result;
}

async function api(request: Request, env: any, headers: Record<string, string>) {
  const url = new URL(request.url);
  let path = url.pathname;
  const functionName = "portfolio";
  const marker = `/functions/v1/${functionName}`;
  if (path.startsWith(marker)) path = path.slice(marker.length) || "/";
  if (path === "/api/health" && request.method === "GET") return json({ ok: true }, 200, headers);
  if (path === "/api/state" && request.method === "GET") {
    const result = await rpc(env, "portfolio_state");
    return result.failure ? json({ error: result.error }, result.status, headers) : json(result, 200, headers);
  }
  if (path === "/api/projects" && request.method === "POST") {
    try {
      const body = await request.json(), project = cleanProject(body.project);
      const result: any = await rpc(env, "portfolio_create_project", { p_project: project });
      if (result.failure) return json({ error: result.error }, result.status, headers);
      const status = Number(result.status || 201); delete result.status;
      if (result.ok === false) { const code = Number(result.httpStatus || 400); delete result.ok; delete result.httpStatus; return json(result, code, headers); }
      delete result.ok;
      return json(result, status, headers);
    } catch (error) { return json({ error: error instanceof Error ? error.message : "الطلب غير صالح." }, 400, headers); }
  }
  if (path === "/api/state" && request.method === "PUT") {
    try {
      const body = await request.json();
      if (!Array.isArray(body.projects) || !Number.isInteger(body.expectedRevision)) throw new Error("بيانات الاستيراد غير صالحة.");
      const projects = body.projects.map(cleanProject), ids = new Set(projects.map((p: any) => p.projectId));
      if (ids.size !== projects.length) throw new Error("يوجد رقم مشروع مكرر.");
      const result: any = await rpc(env, "portfolio_import_projects", { p_expected_revision: body.expectedRevision, p_projects: projects });
      if (result.failure) return json({ error: result.error }, result.status, headers);
      const status = Number(result.status || (result.ok === false ? result.httpStatus || 409 : 200));
      delete result.status; delete result.ok; delete result.httpStatus;
      return json(result, status, headers);
    } catch (error) { return json({ error: error instanceof Error ? error.message : "الطلب غير صالح." }, 400, headers); }
  }
  const match = path.match(/^\/api\/projects\/(\d+)$/);
  if (match && request.method === "PUT") {
    try {
      const body = await request.json(), oldId = Number(match[1]);
      if (!Number.isInteger(body.expectedVersion)) throw new Error("إصدار المشروع غير صالح.");
      const project = cleanProject(body.project);
      const result: any = await rpc(env, "portfolio_update_project", { p_old_id: oldId, p_project: project, p_expected_version: body.expectedVersion });
      if (result.failure) return json({ error: result.error }, result.status, headers);
      const status = Number(result.status || (result.ok === false ? result.httpStatus || 409 : 200));
      delete result.status; delete result.ok; delete result.httpStatus;
      return json(result, status, headers);
    } catch (error) { return json({ error: error instanceof Error ? error.message : "الطلب غير صالح." }, 400, headers); }
  }
  if (match && request.method === "DELETE") {
    try {
      const body = await request.json();
      if (!Number.isInteger(body.expectedVersion)) throw new Error("إصدار المشروع غير صالح.");
      const result: any = await rpc(env, "portfolio_delete_project", { p_project_id: Number(match[1]), p_expected_version: body.expectedVersion });
      if (result.failure) return json({ error: result.error }, result.status, headers);
      const status = Number(result.status || (result.ok === false ? result.httpStatus || 409 : 200));
      delete result.status; delete result.ok; delete result.httpStatus;
      return json(result, status, headers);
    } catch (error) { return json({ error: error instanceof Error ? error.message : "الطلب غير صالح." }, 400, headers); }
  }
  return json({ error: "المسار غير موجود." }, 404, headers);
}

Deno.serve(async (request: Request) => {
  const env = Deno.env;
  const origin = request.headers.get("Origin") || "";
  const allowed = env.get("ALLOWED_ORIGIN") || "";
  const headers = corsHeaders(origin, allowed);
  if (request.method === "OPTIONS") {
    if (!allowed || origin !== allowed) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers });
  }
  if (!allowed || origin !== allowed) return json({ error: "هذا الموقع غير مسموح له بالاتصال بالخادم." }, 403, headers);

  const url = new URL(request.url);
  let path = url.pathname;
  const marker = "/functions/v1/portfolio";
  if (path.startsWith(marker)) path = path.slice(marker.length) || "/";
  if (path === "/login" && request.method === "POST") {
    try {
      const body = await request.json();
      const expected = env.get("TEAM_ACCESS_CODE") || "", sessionSecret = env.get("SESSION_SECRET") || "";
      if (!expected || !constantTimeEqual(String(body.code || ""), expected)) return json({ error: "رمز الفريق غير صحيح." }, 401, headers);
      if (sessionSecret.length < 32) return json({ error: "إعداد جلسة الدخول غير مكتمل؛ تواصل مع مسؤول الموقع." }, 503, headers);
      return json({ access_token: await signSession(sessionSecret), expires_in: 86400 }, 200, headers);
    } catch { return json({ error: "تعذر إكمال تسجيل الدخول." }, 400, headers); }
  }
  if (!await validSession(request, env.get("SESSION_SECRET") || "")) return json({ error: "انتهت الجلسة أو يلزم تسجيل الدخول." }, 401, headers);
  return api(request, env, headers);
});
