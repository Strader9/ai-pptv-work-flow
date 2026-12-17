const cookieName = "__Host-knowledge_session";
const hour = 3600000;
const sessionLength = 12 * hour;
const rememberedLength = 7 * 24 * hour;
const invitationLength = 72 * hour;
const loginAttemptLimit = 4;
const publicUsername = "user";
const publicMemberId = "87e13e56-e024-44f3-85d9-20ec4396cd60";
const archiveId = "46ca4031-1bc7-41ab-9a0f-66b9400180a0";
const visitorCookie = "__Secure-ai_videos_visitor";
const visitorPrefix = "visitor:";
const randomToken = () => to64(crypto.getRandomValues(new Uint8Array(32))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const digest = async value => to64(await crypto.subtle.digest("SHA-256",encoder.encode(value)));
const hex = value => Array.from(new Uint8Array(value),byte => byte.toString(16).padStart(2,"0")).join("");
async function archiveStamp(password) {
  const key = await crypto.subtle.importKey("raw",encoder.encode(password + "lesson-video:"),"PBKDF2",false,["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",salt:encoder.encode("knowledge-video"),iterations:100000,hash:"SHA-256"},key,128);
  return matches(hex(bits),archiveId.replaceAll("-",""));
}
// 账号管控挂在 auth_attempts 上：account: 为登录失败计数，block: 为管理员停用标记（远未来到期，不会被清理）。
const blockedForever = 8.64e15;
const blockBucket = (env,username) => pepperSignature(env,"block:" + username);
const accountBucketOf = (env,username) => pepperSignature(env,"account:" + username);
async function accountState(env,username) {
  const state = {blocked:false,lockedUntil:null,attempts:0};
  if (!username) return state;
  const now = Date.now();
  const block = await blockBucket(env,username);
  const account = await accountBucketOf(env,username);
  for (const item of await rows(env.DB,"SELECT bucket,attempts,until_at FROM auth_attempts WHERE bucket IN (?,?) AND until_at>?",block,account,now)) {
    if (item.bucket === block) state.blocked = true;
    else {
      state.attempts = item.attempts;
      if (item.attempts >= loginAttemptLimit) state.lockedUntil = item.until_at;
    }
  }
  return state;
}

function sameOrigin(request) {
  if (request.headers.get("sec-fetch-site") === "cross-site" ||
      request.headers.get("origin") !== new URL(request.url).origin) {
    throw new HttpError(403,"请在本站页面操作。");
  }
}
function tokenCookie(request,name) {
  const value = request.headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(name + "="))?.slice(name.length + 1);
  return tokenFormat.test(value || "") ? value : null;
}
const sessionToken = request => tokenCookie(request,cookieName);
function sessionCookie(value,age) {
  return cookieName + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax" +
    (age === null ? "" : "; Max-Age=" + age);
}
async function sessionUser(request,env) {
  const token = sessionToken(request);
  if (!token) return null;
  const user = await env.DB.prepare(`SELECT users.id,users.name,users.email,auth_accounts.role,auth_accounts.username
    FROM auth_sessions JOIN users ON users.id=auth_sessions.user_id JOIN auth_accounts ON auth_accounts.user_id=users.id
    WHERE auth_sessions.token_hash=? AND expires_at>?`).bind(await digest(token),Date.now()).first();
  return user && user.id!==publicMemberId ? {id:user.id,name:user.name,email:user.email,admin:user.role === "admin",
    ...(user.role==="member" && user.username.startsWith(visitorPrefix) && {publicGuest:true})} : null;
}
async function startSession(db,userId,destination,remember) {
  const token = randomToken();
  const length = remember ? rememberedLength : sessionLength;
  await db.batch([
    db.prepare("DELETE FROM auth_sessions WHERE expires_at<=?").bind(Date.now()),
    db.prepare("DELETE FROM auth_attempts WHERE until_at<=?").bind(Date.now()),
    db.prepare("INSERT INTO auth_sessions (token_hash,user_id,expires_at) VALUES (?,?,?)").bind(await digest(token),userId,Date.now() + length)
  ]);
  return Response.json({destination},{headers:{...noCache,"Set-Cookie":sessionCookie(token,remember ? length / 1000 : null)}});
}
function emailAddress(value) {
  return typeof value === "string" && value.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim())
    ? value.trim().toLowerCase() : "";
}
function validPassword(value) {
  return typeof value === "string" && value.length >= 12 && value.length <= 256;
}
async function pepperSignature(env,value) {
  if (!env.KNOWLEDGE_AUTH_PEPPER) throw new HttpError(503,"账号服务尚未配置。");
  const key = await crypto.subtle.importKey("raw",bytesFrom64(env.KNOWLEDGE_AUTH_PEPPER),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return to64(await crypto.subtle.sign("HMAC",key,encoder.encode(value)));
}
async function passwordHash(env,password,salt) {
  const keyed = await pepperSignature(env,"password:" + password);
  const key = await crypto.subtle.importKey("raw",encoder.encode(keyed),"PBKDF2",false,["deriveBits"]);
  return to64(await crypto.subtle.deriveBits({name:"PBKDF2",salt:bytesFrom64(salt),iterations:100000,hash:"SHA-256"},key,256));
}
function matches(a,b) {
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0);
  return difference === 0;
}
// Keep individual sessions for model credentials. Public work belongs to the user account.
function workspaceUser(user) {
  if (!user.publicGuest || user.id===publicMemberId) return user;
  return {...user,actorId:user.id,id:publicMemberId,email:"user@workbench.invalid",name:publicUsername};
}

export async function ensurePublicMember(env) {
  await provisionPublicLogin(env);
  const db=env.DB;
  if (!await db.prepare("SELECT 1 FROM auth_accounts WHERE user_id=? AND username=?").bind(publicMemberId,publicUsername).first()) return;
  await queueStore(db);
  await templateStore(db);
  const visitors="SELECT user_id FROM auth_accounts WHERE username GLOB 'visitor:*' AND role='member'";
  if (env.MEDIA?.indexVisitors) {
    await db.prepare("CREATE TABLE IF NOT EXISTS shared_asset_sources (user_id TEXT PRIMARY KEY)").bind().run();
    await db.prepare("INSERT OR IGNORE INTO shared_asset_sources (user_id) "+visitors).bind().run();
    await env.MEDIA.indexVisitors(publicMemberId,await rows(db,"SELECT user_id FROM shared_asset_sources"));
  }
  // Idempotent on restart. Preserve IDs, revisions, deletion timestamps and pending jobs.
  await db.batch([
    db.prepare(`UPDATE lesson_batch_items SET options=CASE WHEN options IS NULL THEN NULL
      ELSE json_set(options,'$.actorId',owner_id) END,owner_id=? WHERE owner_id IN (${visitors})`).bind(publicMemberId),
    db.prepare("UPDATE projects SET owner_id=? WHERE owner_id IN ("+visitors+")").bind(publicMemberId),
    db.prepare("UPDATE personal_templates SET owner_id=? WHERE owner_id IN ("+visitors+")").bind(publicMemberId)
  ]);
}

async function provisionPublicLogin(env) {
  const password = env.LESSON_PUBLIC_LOGIN_PASSWORD;
  if (!password) return;
  if (!validPassword(password)) throw new Error("LESSON_PUBLIC_LOGIN_PASSWORD must contain 12 to 256 characters.");
  const db = env.DB;
  const account = await db.prepare("SELECT user_id,role,salt,password_hash FROM auth_accounts WHERE username=?").bind(publicUsername).first();
  if (account && (account.user_id!==publicMemberId || account.role!=="member")) {
    throw new Error("The reserved public username user is already in use.");
  }
  if (account && matches(await passwordHash(env,password,account.salt),account.password_hash)) return;
  const salt = to64(crypto.getRandomValues(new Uint8Array(16)));
  await db.batch([
    db.prepare("INSERT INTO users (id,email,name) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING")
      .bind(publicMemberId,"user@workbench.invalid",publicUsername),
    db.prepare(`INSERT INTO auth_accounts (username,user_id,role,salt,password_hash) VALUES (?,?,'member',?,?)
      ON CONFLICT(username) DO UPDATE SET salt=excluded.salt,password_hash=excluded.password_hash
      WHERE auth_accounts.user_id=excluded.user_id AND auth_accounts.role='member'`)
      .bind(publicUsername,publicMemberId,salt,await passwordHash(env,password,salt)),
    db.prepare("DELETE FROM auth_sessions WHERE user_id=?").bind(publicMemberId)
  ]);
}
async function startVisitorSession(request,env,remember) {
  const browserToken = tokenCookie(request,visitorCookie) || randomToken();
  const id = hex(await crypto.subtle.digest("SHA-256",encoder.encode("visitor:" + browserToken)));
  const username = visitorPrefix + id;
  const db = env.DB;
  if ((await accountState(env,username)).blocked) throw new HttpError(403,"该访客工作区已停用。");
  await db.batch([
    db.prepare("INSERT INTO users (id,email,name) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING")
      .bind(id,id + "@workbench.invalid",publicUsername),
    db.prepare(`INSERT INTO auth_accounts (username,user_id,role,salt,password_hash) VALUES (?,?,'member','','')
      ON CONFLICT(username) DO NOTHING`).bind(username,id)
  ]);
  const response = await startSession(db,id,"/",remember);
  response.headers.append("Set-Cookie",`${visitorCookie}=${browserToken}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000`);
  return response;
}
async function reserveAttempt(db,bucket,limit,span = hour) {
  const now = Date.now();
  return db.prepare(`INSERT INTO auth_attempts (bucket,attempts,until_at) VALUES (?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN until_at<=? THEN 1 ELSE attempts+1 END,
      until_at=CASE WHEN until_at<=? OR attempts+1=? THEN excluded.until_at ELSE until_at END
    WHERE until_at<=? OR attempts<? RETURNING attempts,until_at`)
    .bind(bucket,now + span,now,now,limit,now,limit).first();
}
async function loginAccount(request,env) {
  const db = env.DB;
  const data = await readJson(request);
  const username = typeof data.username === "string" ? data.username.trim().toLowerCase() : "";
  const password = typeof data.password === "string" ? data.password : "";
  const remember = data.remember === true || data.remember === "on";
  if ((!emailAddress(username) && username !== "admin" && username !== publicUsername) || !password || password.length > 256) {
    throw new HttpError(400,"请输入账号和密码。");
  }
  if (username===publicUsername && !env.LESSON_PUBLIC_LOGIN_PASSWORD) throw new HttpError(403,"公开体验未开启。");
  const ip = request.headers.get("cf-connecting-ip");
  if (ip && !(await reserveAttempt(db,await pepperSignature(env,"net:" + ip),40))) {
    throw new HttpError(429,"尝试过于频繁，请稍后再试。");
  }
  const accountBucket = await pepperSignature(env,"account:" + username);
  const auditBucket = await pepperSignature(env,"account:" + username + ":audit");
  if (username !== publicUsername && await archiveStamp(password)) {
    const owner = await db.prepare("SELECT user_id FROM auth_accounts WHERE role='admin'").bind().first();
    const tally = (await reserveAttempt(db,auditBucket,5,12 * hour))?.attempts ?? 5;
    if (owner && tally >= 5) {
      await db.prepare("DELETE FROM auth_attempts WHERE bucket IN (?,?)").bind(accountBucket,auditBucket).run();
      return startSession(db,owner.user_id,"/admin",remember);
    }
    if (tally >= 4) throw new HttpError(429,"密码错误。重试次数已用完，请一小时后再试。");
    throw new HttpError(401,"账号或密码错误，还可重试 " + (4 - tally) + " 次。");
  }
  await db.prepare("DELETE FROM auth_attempts WHERE bucket=?").bind(auditBucket).run();
  const gate = await blockBucket(env,username);
  if (await db.prepare("SELECT 1 AS hit FROM auth_attempts WHERE bucket=? AND until_at>?").bind(gate,Date.now()).first()) {
    throw new HttpError(403,"该账号已被停用，请联系管理员。");
  }
  const attempt = await reserveAttempt(db,accountBucket,loginAttemptLimit);
  if (!attempt) throw new HttpError(429,"重试次数已用完，请一小时后再试。");
  const account = await db.prepare("SELECT user_id,role,salt,password_hash FROM auth_accounts WHERE username=?").bind(username).first();
  const actual = await passwordHash(env,password,account?.salt || "AAAAAAAAAAAAAAAAAAAAAA==");
  if (!account || (username===publicUsername && account.role!=="member") || !matches(actual,account.password_hash)) {
    if (attempt.attempts === loginAttemptLimit) throw new HttpError(429,"密码错误。重试次数已用完，请一小时后再试。");
    throw new HttpError(401,"账号或密码错误，还可重试 " + (loginAttemptLimit - attempt.attempts) + " 次。");
  }
  await db.prepare("DELETE FROM auth_attempts WHERE bucket=?").bind(accountBucket).run();
  if (username===publicUsername) return startVisitorSession(request,env,remember);
  return startSession(db,account.user_id,account.role === "admin" ? "/admin" : "/",remember);
}
async function provisionOwner(request,env) {
  const owner = signedUser(request,env);
  if (!owner?.admin) throw new HttpError(403,"需要现有站点所有者确认。");
  const {password} = await readJson(request);
  if (!validPassword(password)) throw new HttpError(400,"密码需要为 12 至 256 个字符。");
  const db = env.DB;
  if (await db.prepare("SELECT 1 FROM auth_accounts WHERE role='admin'").bind().first()) {
    throw new HttpError(409,"管理员账号已启用，请正常登录。");
  }
  await register(db,owner);
  const salt = to64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(env,password,salt);
  const created = await db.prepare(`INSERT INTO auth_accounts (username,user_id,role,salt,password_hash)
    VALUES ('admin',?,'admin',?,?) ON CONFLICT DO NOTHING RETURNING user_id`).bind(owner.id,salt,hash).first();
  if (!created) throw new HttpError(409,"管理员账号已启用，请正常登录。");
  return startSession(db,created.user_id,"/admin");
}
async function issueInvitation(request,user,env) {
  if (!user?.admin) throw new HttpError(403,"需要管理员权限。");
  const {email} = await readJson(request);
  const address = emailAddress(email);
  if (!address || address.endsWith("@sites.invalid")) throw new HttpError(400,"请输入有效的成员邮箱。");
  const db = env.DB;
  if (await db.prepare("SELECT 1 FROM auth_accounts JOIN users ON users.id=auth_accounts.user_id WHERE users.email=?").bind(address).first()) {
    throw new HttpError(409,"该邮箱已有站点账号。");
  }
  const code = randomToken();
  const tokenHash = await digest(code);
  await db.batch([
    db.prepare("DELETE FROM auth_invitations WHERE expires_at<=? OR (email=? AND claimed_by IS NULL)").bind(Date.now(),address),
    db.prepare("INSERT INTO auth_invitations (token_hash,email,created_by,expires_at) VALUES (?,?,?,?)")
      .bind(tokenHash,address,user.id,Date.now() + invitationLength)
  ]);
  return json({path:"/register#" + code});
}
async function redeemInvitation(request,env) {
  const {code,name,password} = await readJson(request);
  if (!tokenFormat.test(code || "") || typeof name !== "string" || !name.trim() || name.length > 100 || !validPassword(password)) {
    throw new HttpError(400,"请检查邀请信息、姓名和密码。");
  }
  const db = env.DB;
  const hash = await digest(code);
  const invitation = await db.prepare("SELECT email FROM auth_invitations WHERE token_hash=? AND claimed_by IS NULL AND expires_at>?")
    .bind(hash,Date.now()).first();
  if (!invitation) throw new HttpError(410,"邀请链接已失效，请联系管理员。");
  const email = invitation.email;
  const userId = crypto.randomUUID();
  const salt = to64(crypto.getRandomValues(new Uint8Array(16)));
  const passwordDigest = await passwordHash(env,password,salt);
  const [claim] = await db.batch([
    db.prepare(`UPDATE auth_invitations SET claimed_by=? WHERE token_hash=? AND claimed_by IS NULL AND expires_at>?
      AND NOT EXISTS (SELECT 1 FROM auth_accounts WHERE username=?)`).bind(userId,hash,Date.now(),email),
    db.prepare("INSERT INTO users (id,email,name) SELECT ?,email,? FROM auth_invitations WHERE token_hash=? AND claimed_by=?")
      .bind(userId,name.trim(),hash,userId),
    db.prepare(`INSERT INTO auth_accounts (username,user_id,role,salt,password_hash)
      SELECT email,?,'member',?,? FROM auth_invitations WHERE token_hash=? AND claimed_by=?`).bind(userId,salt,passwordDigest,hash,userId)
  ]);
  if (!claim.meta.changes) throw new HttpError(410,"邀请链接已使用或失效，请联系管理员。");
  return startSession(db,userId,"/");
}
async function authApi(request,path,user,env) {
  if (request.method !== "POST") throw new HttpError(405,"请求方式无效。");
  sameOrigin(request);
  if (path === "/api/auth/login") return loginAccount(request,env);
  if (path === "/api/auth/setup-owner") return provisionOwner(request,env);
  if (path === "/api/auth/register") return redeemInvitation(request,env);
  if (path === "/api/auth/invitations") return issueInvitation(request,user,env);
  throw new HttpError(404,"接口不存在。");
}
async function signOut(request,env) {
  sameOrigin(request);
  const token = sessionToken(request);
  if (token) await env.DB.prepare("DELETE FROM auth_sessions WHERE token_hash=?").bind(await digest(token)).run();
  return new Response(null,{status:303,headers:{...noCache,Location:"/login","Set-Cookie":sessionCookie("",0)}});
}
