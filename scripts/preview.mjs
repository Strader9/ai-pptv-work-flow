import http from "node:http";
import {Readable} from "node:stream";
import {pipeline} from "node:stream/promises";
import {spawn} from "node:child_process";
import {mkdir,readdir,readFile,rm,stat,writeFile} from "node:fs/promises";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {dirname,join} from "node:path";
import worker,{ensurePublicMember,runNextLesson} from "../dist/server/index.js";
import {lessonRenderer,lessonProduction} from "./lesson-engine.mjs";

// 本地演示口令只从 .env.local 读取（该文件不入库），源码里不保留任何明文口令。
try { process.loadEnvFile(fileURLToPath(new URL("../.env.local",import.meta.url))); } catch {}
const adminPassword = process.env.PREVIEW_ADMIN_PASSWORD || randomUUID().slice(0,10) + "Aa1!";

const port = Number(process.env.LESSON_PREVIEW_PORT || 8787);
const localOrigin = "http://127.0.0.1:" + port;
const publicURL = process.env.LESSON_PUBLIC_URL ? new URL(process.env.LESSON_PUBLIC_URL) : null;
if (publicURL && (publicURL.protocol!=="https:" || publicURL.username || publicURL.password ||
    publicURL.search || publicURL.hash || !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]*\/?$/i.test(publicURL.pathname))) {
  throw new Error("LESSON_PUBLIC_URL must be an HTTPS URL with an optional path.");
}
const origin = publicURL?.origin || localOrigin;
const basePath = publicURL?.pathname.replace(/\/$/,"") || "";
const localLogin = localOrigin + basePath + "/login";
const internalCookie = "__Host-knowledge_session";
const visitorCookie = "__Secure-ai_videos_visitor";
const browserCookie = basePath ? "__Secure-ai_videos_workflow_session" : publicURL ? internalCookie : "local_preview_session";
const browserVisitorCookie = publicURL ? visitorCookie : "local_preview_visitor";
const dataDirectory = process.env.LESSON_PREVIEW_DATA_DIR || new URL("../.preview-data/",import.meta.url);
await mkdir(dataDirectory,{recursive:true});
const dataPath = dataDirectory instanceof URL ? fileURLToPath(dataDirectory) : dataDirectory;
const db = new DatabaseSync(join(dataPath,"workbench.sqlite"));
db.exec("CREATE TABLE IF NOT EXISTS preview_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)");
for (const file of ["0000_workspaces","0001_site_accounts","0003_video_jobs"]) {
  if (db.prepare("SELECT value FROM preview_settings WHERE key=?").get(file)) continue;
  const sql = await readFile(new URL("../drizzle/" + file + ".sql",import.meta.url),"utf8");
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!db.prepare("SELECT value FROM preview_settings WHERE key=?").get(file)) {
      db.exec(sql);
      db.prepare("INSERT INTO preview_settings VALUES (?,?)").run(file,"applied");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function previewSecret(key) {
  db.prepare("INSERT OR IGNORE INTO preview_settings VALUES (?,?)").run(key,randomBytes(32).toString("base64"));
  return db.prepare("SELECT value FROM preview_settings WHERE key=?").get(key).value;
}
function statement(sql) {
  const query = db.prepare(sql);
  return {bind(...params) { return {
    run:async () => query.run(...params),
    execute:() => ({meta:query.run(...params)}),
    first:async () => query.get(...params) ?? null,
    all:async () => ({results:query.all(...params)})
  }; }};
}
const mediaRoot = process.env.LESSON_PREVIEW_DATA_DIR ? join(dataPath,"media") : fileURLToPath(new URL("../.media/",import.meta.url));
const mediaTypes = {mp4:"video/mp4",m4v:"video/x-m4v",webm:"video/webm",mov:"video/quicktime"};
const mediaFile = key => {
  if (!/^(?:production\/[a-f0-9]{64}\/[a-f0-9-]{36}\.(?:png|font)|[a-z0-9]+\/[a-z0-9-]+\.[a-z0-9]+)$/i.test(key)) throw new Error("非法的媒体路径：" + key);
  return join(mediaRoot,key);
};
// 线上是 R2 bucket（env.MEDIA），本地用 .media/ 目录做同形状的替身：put / head / get / delete。
function mediaStore() {
  // Existing visitor assets stay in place. Only the public workspace resolves their old paths.
  const legacy = new Map();
  const folder = id=>"production/"+createHash("sha256").update(id).digest("hex")+"/";
  const resolveFile = key=>mediaFile(legacy.get(key) || key);
  const typeOf = key => mediaTypes[key.split(".").pop().toLowerCase()] || "application/octet-stream";
  return {
    async indexVisitors(sharedId,visitors) {
      const shared=folder(sharedId);
      const folders=new Set(visitors.map(v=>folder(v.user_id)));
      const list=async path=>readdir(path,{withFileTypes:true}).catch(error=>{
        if(error.code==="ENOENT")return [];
        throw error;
      });
      for(const entry of await list(join(mediaRoot,"production"))){
        const prefix="production/"+entry.name+"/";
        if(!entry.isDirectory() || !folders.has(prefix))continue;
        for(const file of await list(join(mediaRoot,prefix))){
          if(file.isFile() && /^[a-f0-9-]{36}\.(?:png|font)$/i.test(file.name))legacy.set(shared+file.name,prefix+file.name);
        }
      }
    },
    async put(key,data,options = {}) {
      const file = mediaFile(key);
      await mkdir(dirname(file),{recursive:true});
      const buffer = Buffer.from(data);
      await writeFile(file,buffer);
      return {size:buffer.byteLength,httpMetadata:{contentType:options.httpMetadata?.contentType || typeOf(key)}};
    },
    async head(key) {
      const info = await stat(resolveFile(key)).catch(() => null);
      return info ? {size:info.size,httpMetadata:{contentType:typeOf(key)}} : null;
    },
    async get(key,options) {
      const buffer = await readFile(resolveFile(key)).catch(() => null);
      if (!buffer) return null;
      const offset = options?.range?.offset ?? 0;
      const length = Math.min(options?.range?.length ?? buffer.length,buffer.length - offset);
      return {
        size:buffer.length,range:{offset,length},
        httpMetadata:{contentType:typeOf(key)},
        body:new Response(buffer.subarray(offset,offset + length)).body
      };
    },
    async delete(key) { await rm(mediaFile(key),{force:true}); }
  };
}
const env = {
  BACKGROUND_QUEUE:true,
  DB:{prepare:statement,batch:async statements => {
    db.exec("BEGIN");
    try { const results = statements.map(item => item.execute()); db.exec("COMMIT"); return results; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }},
  MEDIA:mediaStore(),
  LESSON_RENDER:lessonRenderer(join(dataPath,"render-cache")),
  LESSON_PRODUCTION:lessonProduction,
  LESSON_DAILY_MODEL_LIMIT:process.env.LESSON_DAILY_MODEL_LIMIT,
  LESSON_PUBLIC_LOGIN_PASSWORD:process.env.LESSON_PUBLIC_LOGIN_PASSWORD,
  LESSON_PUBLIC_DAILY_LIMIT:process.env.LESSON_PUBLIC_DAILY_LIMIT,
  LESSON_PUBLIC_CONCURRENCY:process.env.LESSON_PUBLIC_CONCURRENCY,
  DEEPSEEK_API_KEY:process.env.DEEPSEEK_API_KEY,
  DRAFT_API_ORIGINS:process.env.DRAFT_API_ORIGINS,
  KNOWLEDGE_OWNER_EMAIL:"owner@example.com",
  KNOWLEDGE_KEY_ENCRYPTION:previewSecret("encryption"),
  KNOWLEDGE_AUTH_PEPPER:previewSecret("pepper")
};
const appPath = value => /^\/(?!\/)/.test(value) ? basePath + value : value;
function requestCookies(value) {
  return (value || "").split(";").map(cookie => cookie.trim()).flatMap(cookie => {
    if (cookie.startsWith(browserCookie + "=")) return [internalCookie + cookie.slice(browserCookie.length)];
    if (cookie.startsWith(browserVisitorCookie + "=")) return [visitorCookie + cookie.slice(browserVisitorCookie.length)];
    return [];
  }).join("; ");
}
function responseCookie(value) {
  let cookie = value;
  if (value.startsWith(internalCookie + "=")) cookie = browserCookie + value.slice(internalCookie.length);
  if (value.startsWith(visitorCookie + "=")) cookie = browserVisitorCookie + value.slice(visitorCookie.length);
  if (!publicURL) return cookie.replace("; Secure","");
  return basePath ? cookie.replace("; Path=/;","; Path=" + basePath + "/;") : cookie;
}

async function call(path,{method = "GET",body,headers = {},cookie} = {}) {
  const sent = {...headers};
  if (body) sent["Content-Type"] = "application/json";
  if (method !== "GET") sent.Origin = origin;
  if (cookie) sent.Cookie = cookie;
  const response = await worker.fetch(new Request(origin + path,{
    method,headers:sent,body:body ? JSON.stringify(body) : undefined
  }),env);
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return {status:response.status,data,text,cookie:response.headers.get("set-cookie")?.split(";")[0]};
}

if (!db.prepare("SELECT username FROM auth_accounts WHERE username=?").get("admin")) {
  const owner = {"oai-authenticated-user-id":"owner","oai-authenticated-user-email":"owner@example.com"};
  const setup = await call("/api/auth/setup-owner",{method:"POST",body:{password:adminPassword},headers:owner});
  if (setup.status>=400) throw new Error("首次管理员初始化失败 (" + setup.status + ")");
  console.log("首次管理员登录：admin / " + adminPassword);
}
await ensurePublicMember(env);

const openBrowser = () => spawn("cmd",["/c","start","",localLogin],{stdio:"ignore",detached:true}).unref();

http.createServer(async (request,response) => {
  const incoming = new URL(localOrigin + request.url);
  if (basePath && !incoming.pathname.startsWith(basePath + "/")) {
    response.writeHead(404).end();
    return;
  }
  const sent = {...request.headers};
  delete sent.host;
  delete sent.connection;
  if (sent.cookie) sent.cookie = requestCookies(sent.cookie);
  for (const name of Object.keys(sent)) {
    if (name.startsWith("oai-authenticated-user-")) delete sent[name];
  }
  const abort = new AbortController();
  response.on("close",() => { if (!response.writableEnded) abort.abort(); });
  const result = await worker.fetch(new Request(origin + incoming.pathname.slice(basePath.length) + incoming.search,{
    method:request.method,headers:sent,signal:abort.signal,
    ...(!["GET","HEAD"].includes(request.method) && {body:Readable.toWeb(request),duplex:"half"})
  }),env);
  if (abort.signal.aborted) return;
  const headers = {};
  result.headers.forEach((value,name) => { headers[name] = name === "location" ? appPath(value) : value; });
  const cookies = result.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies.map(responseCookie);
  if (basePath && headers["content-type"]?.startsWith("text/html")) {
    const html = (await result.text()).replace(/(\s(?:href|src|action)=")\/(?!\/)/gi,"$1" + basePath + "/");
    delete headers["content-length"];
    response.writeHead(result.status,headers).end(html);
    return;
  }
  response.writeHead(result.status,headers);
  if (!result.body) {
    response.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(result.body),response);
  } catch (error) {
    if (!abort.signal.aborted) console.error("Preview response stream failed:",error.message);
  }
}).on("error",error => {
  if (error.code !== "EADDRINUSE") throw error;
  console.log("已有预览在运行：" + localLogin);
  if (process.argv.includes("--open")) openBrowser();
  process.exit(publicURL ? 1 : 0);
}).listen(port,"127.0.0.1",() => {
  async function pump() {
    let busy = false;
    try { busy = await runNextLesson(env); }
    catch(error) { console.error("后台任务异常",error.message); }
    setTimeout(pump,busy?100:1600).unref();
  }
  pump();
  console.log("preview ready at " + localLogin);
  if (process.argv.includes("--open")) openBrowser();
});
