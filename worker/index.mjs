const MAX_JSON_BYTES = 900_000;
const noCache = {"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const encoder = new TextEncoder();
const idPattern = /^[a-f0-9-]{36}$/i;
const captureEmailPattern = "sites-shared-capture+%@sites.invalid";
const adminLoginPath = "/admin/login";
const userLoginPath = "/login";
const adminPages = new Set(["/admin","/admin/templates","/admin/users/new","/admin/invite"]);
const adminScripts = new Set(["/js/admin.js","/js/admin-api.js","/js/admin-templates.js","/js/admin-new-user.js","/js/admin-invite.js"]);

class HttpError extends Error {
  constructor(status,message) {
    super(message);
    this.status = status;
  }
}
function json(value,status = 200) {
  return Response.json(value,{status,headers:noCache});
}
function signedUser(request,env) {
  const id = request.headers.get("oai-authenticated-user-id");
  const email = request.headers.get("oai-authenticated-user-email")?.trim().toLowerCase();
  if (!id || !email) return null;
  let name = request.headers.get("oai-authenticated-user-full-name") || email;
  if (request.headers.get("oai-authenticated-user-full-name-encoding") === "percent-encoded-utf-8") {
    try { name = decodeURIComponent(name); } catch { name = email; }
  }
  const capture = email.startsWith("sites-shared-capture+") && email.endsWith("@sites.invalid");
  return {id,email,name,capture,admin:!capture && email === env.KNOWLEDGE_OWNER_EMAIL?.trim().toLowerCase()};
}
async function readJson(request) {
  const decoder = new TextDecoder();
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) {
    throw new HttpError(415,"请求格式需要为 JSON。");
  }
  const stream = request.body?.getReader();
  const chunks = [];
  let size = 0;
  if (stream) {
    while (true) {
      const {done,value} = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) {
        await stream.cancel();
        throw new HttpError(413,"当前项目或接口配置超出保存容量。");
      }
      chunks.push(decoder.decode(value,{stream:true}));
    }
  }
  try {
    const result = JSON.parse(chunks.join("") + decoder.decode());
    if (!result || Array.isArray(result) || typeof result !== "object") throw new Error();
    return result;
  } catch {
    throw new HttpError(400,"请求数据无效。");
  }
}
async function encryptionKey(env) {
  if (!env.KNOWLEDGE_KEY_ENCRYPTION) throw new HttpError(503,"密钥保管服务尚未配置。");
  return crypto.subtle.importKey("raw",Uint8Array.from(atob(env.KNOWLEDGE_KEY_ENCRYPTION),c=>c.charCodeAt(0)),{name:"AES-GCM"},false,["encrypt","decrypt"]);
}
const bytesFrom64 = value => Uint8Array.from(atob(value),char=>char.charCodeAt(0));
const to64 = value => btoa(String.fromCharCode(...new Uint8Array(value)));
async function protect(value,owner,id,env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode(JSON.stringify([owner,id]))},await encryptionKey(env),encoder.encode(value));
  return to64(iv) + "." + to64(cipher);
}
async function reveal(value,owner,id,env) {
  const [iv,cipher] = value.split(".").map(bytesFrom64);
  const clear = await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:encoder.encode(JSON.stringify([owner,id]))},await encryptionKey(env),cipher);
  return new TextDecoder().decode(clear);
}
function modelResponse(row) {
  return {...JSON.parse(row.config),id:row.id,hasKey:Boolean(row.has_key),updatedAt:row.updated_at};
}
function projectResponse(row) {
  const {content,...rest} = row;
  return content ? {...rest,content:JSON.parse(content)} : rest;
}
async function register(db,user) {
  await db.prepare(`INSERT INTO users (id,email,name) VALUES (?,?,?)
    ON CONFLICT(id) DO UPDATE SET email=excluded.email,name=excluded.name
    WHERE email<>excluded.email OR name<>excluded.name`).bind(user.id,user.email,user.name).run();
}
async function rows(db,query,...params) {
  return (await db.prepare(query).bind(...params).all()).results;
}
function validateConfig(body) {
  const kind = body.kind ?? "video";
  if (!["draft","video"].includes(kind)) throw new HttpError(400,"模型用途无效。");
  const config = {};
  for (const name of ["name","model","endpoint","auth","authHeader","mode","status","task","body","output"]) {
    const value = body[name] ?? "";
    if (typeof value !== "string" || value.length > (name === "body" ? 250_000 : 4000)) {
      throw new HttpError(400,"接口配置字段无效。");
    }
    config[name] = value.trim();
  }
  if (!config.name || !config.model || !["Bearer Token","自定义请求头","无鉴权"].includes(config.auth)) throw new HttpError(400,"接口配置尚未填完整。");
  try {
    if (new URL(config.endpoint).protocol !== "https:") throw new Error();
    if (kind === "video") {
      const mapping = JSON.parse(config.body);
      if (!mapping || Array.isArray(mapping) || typeof mapping !== "object") throw new Error();
    }
  } catch {
    throw new HttpError(400,"提交地址或请求体映射无效。");
  }
  if (config.auth === "自定义请求头" && !/^[!#$%&'*+.^_|~0-9A-Za-z-]+$/.test(config.authHeader)) {
    throw new HttpError(400,"鉴权请求头名称无效。");
  }
  if (kind === "draft") {
    const {name,model,endpoint,auth,authHeader} = config;
    return {kind,name,model,endpoint,auth,authHeader};
  }
  if (!config.output || !["direct","poll","callback"].includes(config.mode)) throw new HttpError(400,"视频接口配置尚未填完整。");
  if (config.mode === "poll" && !config.task) throw new HttpError(400,"请填写任务 ID 字段。");
  if (config.mode === "poll" && !config.status.includes("{{task_id}}")) throw new HttpError(400,"请填写轮询地址。");
  return {kind,...config};
}
const templateSeeds = [
  {id:"classic",name:"清晰课件",description:"浅底红色重点，适合理科讲解",kind:"slide",bg:"#fff7f4",ink:"#3d2127",accent:"#b61035",
    doc_name:"清晰课件.md",
    doc:"# 清晰课件\n\n## 适用场景\n理科、通识课的知识点讲解。浅色底、深色字，重点用暗红强调，投影和录屏都不刺眼。\n\n## 画面构成\n- 画布 1920×1080（16:9）\n- 背景 #fff7f4，正文 #3d2127\n- 顶部强调条 #b61035，高 4px\n- 标题在上三分之一，正文左对齐，行距 1.4\n\n## 内容规则\n- 单页正文不超过 40 字，超出请在用户端手动断行\n- 一页只讲一个动作，公式与数字单独成行\n\n## 素材与后续\n- 目前由用户端画布直接绘制，无外置素材\n- 如需插图，放入 web/assets/ 后在本文档里登记文件名"},
  {id:"board",name:"课堂板书",description:"墨绿底与暖色文字，适合慢节奏推导",kind:"slide",bg:"#173e35",ink:"#fff3cc",accent:"#f7d986",
    doc_name:"课堂板书.md",
    doc:"# 课堂板书\n\n## 适用场景\n数学推导、实验复盘这类需要长时间停留的页面。深底暖字，接近真实黑板。\n\n## 画面构成\n- 画布 1920×1080（16:9）\n- 背景 #173e35，正文 #fff3cc\n- 顶部强调条 #f7d986，高 4px\n- 正文左对齐，强调句用强调色单独一行\n\n## 内容规则\n- 单页正文不超过 32 字，留出推导空间\n- 上下两步之间保留一页过渡，避免信息跳变\n\n## 素材与后续\n- 无外置素材\n- 若加入手写体，需要在本文档记录字体文件与授权"},
  {id:"editorial",name:"知识卡片",description:"蓝色侧栏与大标题，适合概念总结",kind:"slide",bg:"#edf0fa",ink:"#26396d",accent:"#3c58a3",
    doc_name:"知识卡片.md",
    doc:"# 知识卡片\n\n## 适用场景\n概念总结、章节回顾。左侧色带 + 大标题，像一页杂志跨页。\n\n## 画面构成\n- 画布 1920×1080（16:9）\n- 背景 #edf0fa，正文 #26396d\n- 左侧色带 #3c58a3，宽 23px，通高\n- 顶部强调条 #3c58a3，高 4px\n\n## 内容规则\n- 单页正文不超过 34 字\n- 标题不超过 12 字，超长请拆成两页\n\n## 素材与后续\n- 无外置素材\n- 后续可扩展为「左图右文」，图片放在 web/assets/ 并在本文档登记"}
];
const maxTemplates = 12;
const templateDocLimit = 20000;
// 模板视频：文件存对象存储（env.MEDIA），数据库里只留 /api/media/ 地址。
const mediaLimit = 64 * 1024 * 1024;
const mediaTypes = {mp4:"video/mp4",m4v:"video/x-m4v",webm:"video/webm",mov:"video/quicktime"};
const mediaNameMark = "?name=";
function mediaBucket(env) {
  if (!env.MEDIA) throw new HttpError(503,"媒体存储尚未配置，暂时无法上传视频文件。");
  return env.MEDIA;
}
function mediaObjectKey(target) {
  let key = target.slice("/api/media/".length).split("?")[0];
  try { key = decodeURIComponent(key); } catch { throw new HttpError(400,"视频地址无效。"); }
  if (!/^[a-z0-9]+\/[a-z0-9-]+\.[a-z0-9]+$/i.test(key)) throw new HttpError(400,"视频地址无效。");
  return key;
}
async function dropMedia(env,media) {
  if (!env.MEDIA || typeof media !== "string" || !media.startsWith("/api/media/")) return;
  try {
    const key = mediaObjectKey(media);
    if (!key.startsWith("lesson/")) await env.MEDIA.delete(key);
  } catch {}
}
function rangeOf(header,size) {
  const match = /^bytes=\s*(\d*)\s*-\s*(\d*)\s*$/.exec((header || "").trim());
  if (!match) return null;
  let start = match[1] === "" ? null : Number(match[1]);
  let end = match[2] === "" ? null : Number(match[2]);
  if (start === null) {
    if (!end) return {invalid:true};
    start = Math.max(0,size - end);
    end = size - 1;
  } else if (end === null || end >= size) {
    end = size - 1;
  }
  if (start >= size || start > end) return {invalid:true};
  return {offset:start,length:end - start + 1};
}
async function mediaResponse(request,path,env) {
  const bucket = mediaBucket(env);
  const key = mediaObjectKey(path);
  const info = await bucket.head(key);
  if (!info) throw new HttpError(404,"视频文件不存在。");
  const size = info.size;
  const range = rangeOf(request.headers.get("range"),size);
  if (range?.invalid) return new Response(null,{status:416,headers:{...noCache,"Content-Range":"bytes */" + size}});
  const object = await bucket.get(key,range ? {range:{offset:range.offset,length:range.length}} : undefined);
  if (!object) throw new HttpError(404,"视频文件不存在。");
  const headers = {
    "Content-Type":info.httpMetadata?.contentType || object.httpMetadata?.contentType || "application/octet-stream",
    "Accept-Ranges":"bytes","Cache-Control":key.startsWith("lesson/") ? "private, no-store" : "private, max-age=604800",
    "Content-Length":String(range ? range.length : size)
  };
  if (range) headers["Content-Range"] = "bytes " + range.offset + "-" + (range.offset + range.length - 1) + "/" + size;
  return new Response(object.body,{status:range ? 206 : 200,headers});
}
let templateReady = null;
function templateStore(db) {
  templateReady ||= (async () => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS personal_templates (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,
      content TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`).bind().run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY,name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'slide',
      bg TEXT NOT NULL DEFAULT '#fff7f4',ink TEXT NOT NULL DEFAULT '#3d2127',accent TEXT NOT NULL DEFAULT '#b61035',
      doc TEXT NOT NULL DEFAULT '',doc_name TEXT NOT NULL DEFAULT '',media TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL)`).bind().run();
    for (const column of ["kind TEXT NOT NULL DEFAULT 'slide'","doc TEXT NOT NULL DEFAULT ''",
      "doc_name TEXT NOT NULL DEFAULT ''","media TEXT NOT NULL DEFAULT ''","production TEXT NOT NULL DEFAULT '{}'"]) {
      try { await db.prepare("ALTER TABLE templates ADD COLUMN " + column).bind().run(); } catch {}
    }
    const count = await db.prepare("SELECT count(*) AS total FROM templates").bind().first();
    if (count?.total) return;
    await db.batch(templateSeeds.map((item,index) => db.prepare(`INSERT OR IGNORE INTO templates
      (id,name,description,kind,bg,ink,accent,doc,doc_name,media,sort,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(item.id,item.name,item.description,item.kind,item.bg,item.ink,item.accent,item.doc,item.doc_name,"",index,Date.now())));
  })().catch(error => {
    templateReady = null;
    throw error;
  });
  return templateReady;
}
const templateColor = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim());
const templateFields = "id,name,description,kind,bg,ink,accent,doc,doc_name,media,production";
function validateTemplate(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const kind = body.kind === "video" ? "video" : "slide";
  const doc = typeof body.doc === "string" ? body.doc.trim() : "";
  const docName = typeof body.doc_name === "string" ? body.doc_name.trim().slice(0,120) : "";
  const media = typeof body.media === "string" ? body.media.trim() : "";
  if (!name || name.length > 30) throw new HttpError(400,"请填写模板名称，30 字以内。");
  if (description.length > 60) throw new HttpError(400,"模板说明请控制在 60 字以内。");
  if (!doc) throw new HttpError(400,"请填写说明文件内容，或上传说明文件。");
  if (doc.length > templateDocLimit) throw new HttpError(400,"说明文件请控制在 2 万字符以内。");
  if (media.length > 500) throw new HttpError(400,"视频地址过长。");
  if (media && !/^(https:\/\/[^\s]+|\/assets\/[^\s]+|\/api\/media\/[^\s]+)$/.test(media)) {
    throw new HttpError(400,"视频来源需要是 https 链接、/assets/ 站内路径，或上传本地视频后得到的地址。");
  }
  for (const key of ["bg","ink","accent"]) {
    if (kind === "video" && !body[key]) continue;
    if (!templateColor(body[key])) throw new HttpError(400,"背景色、文字色和强调色都需要是有效的颜色值。");
  }
  const colors = {
    bg:(templateColor(body.bg) ? body.bg : "#fff7f4").trim().toLowerCase(),
    ink:(templateColor(body.ink) ? body.ink : "#3d2127").trim().toLowerCase(),
    accent:(templateColor(body.accent) ? body.accent : "#b61035").trim().toLowerCase()
  };
  if (colors.bg === colors.ink) throw new HttpError(400,"文字颜色不能与背景色相同。");
  return {name,description,kind,doc,doc_name:docName,media,...colors,
    production:JSON.stringify(productionTemplate(body.production))};
}
const projectStores = new WeakMap();
function projectStore(db) {
  if (!projectStores.has(db)) projectStores.set(db,(async ()=>{
    const migrated = async ()=>(await rows(db,"PRAGMA table_info(projects)")).some(column=>column.name==="deleted_at");
    if (await migrated()) return;
    try { await db.prepare("ALTER TABLE projects ADD COLUMN deleted_at TEXT").bind().run(); }
    catch (error) { if (!await migrated()) throw error; }
  })().catch(error=>{ projectStores.delete(db); throw error; }));
  return projectStores.get(db);
}
async function api(request,path,user,env) {
  const db = env.DB;
  if (!db) throw new HttpError(503,"服务器数据存储尚未就绪。");
  const method = request.method;
  if (method !== "GET") {
    const origin = request.headers.get("origin");
    if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && origin !== new URL(request.url).origin)) {
      throw new HttpError(403,"请在工作台内提交请求。");
    }
  }
  if (/^\/api\/(projects|production|render|templates)(?:\/|$)/.test(path)) user=workspaceUser(user);
  if (path.startsWith("/api/projects") || path.startsWith("/api/production/batch") ||
      path.startsWith("/api/admin/users/") || path.startsWith("/api/admin/projects/")) await projectStore(db);
  if (path.startsWith("/api/media/") && method === "GET") {
    if (mediaObjectKey(path).startsWith("lesson/")) throw new HttpError(404,"视频文件不存在。");
    return await mediaResponse(request,path,env);
  }
  if (path === "/api/lesson/model-usage" && method==="GET") return modelUsage(env,user);
  if (path.startsWith("/api/production/")) return productionApi(request,path,user,env);
  if (path === "/api/lesson/video-prompt" && method === "GET") return json({videoPrompt:await globalVideoPrompt(env)});
  if (path === "/api/draft" && method === "POST") return generateDraft(request,user,env);
  if (path === "/api/lesson/voice" && method === "GET") return json(await globalVoice(env));
  if (path === "/api/lesson/revise" && method === "POST") return reviseLesson(request,user,env);
  if (path === "/api/lesson/plan-export" && method === "POST") return planLessonForExport(request,user,env);
  if (path === "/api/lesson/plan" && method === "POST") return planLesson(request,user,env);
  const progressMatch = path.match(/^\/api\/render\/progress\/([a-f0-9-]{36})$/i);
  if (progressMatch && method==="GET") {
    if (!env.LESSON_RENDER?.progress) throw new HttpError(503,"渲染进度服务未启用。");
    return json(env.LESSON_RENDER.progress(user.id,progressMatch[1]));
  }
  if (path === "/api/render/lesson" && method === "POST") return exportLesson(request,env,user);
  if (path === "/api/me" && method === "GET") {
    await register(db,user);
    return json(user);
  }
  if (path.startsWith("/api/admin/")) {
    if (!user.admin) throw new HttpError(403,"需要管理员权限。");
    await register(db,user);
    return adminApi(request,path,user,env);
  }
  if (path === "/api/templates" && method === "GET") {
    await templateStore(db);
    const existing = await rows(db,`SELECT ${templateFields} FROM templates ORDER BY sort,created_at`);
    const personal = await rows(db,"SELECT id,content FROM personal_templates WHERE owner_id=? ORDER BY updated_at DESC,id",user.id);
    return json([...existing,...personal.map(row=>({id:row.id,...JSON.parse(row.content),personal:true}))]);
  }
  const personalMatch = path.match(/^\/api\/templates\/personal(?:\/([a-f0-9-]{36}))?$/i);
  if (personalMatch && method==="POST") {
    await templateStore(db);
    const body = await readJson(request);
    const template = validateTemplate({...body,kind:"slide",media:"",doc:body.doc || "个人画面模板"});
    const id = personalMatch[1] || crypto.randomUUID();
    if (user.publicGuest) template.version=crypto.randomUUID();
    const content = JSON.stringify(template);
    if (user.publicGuest && personalMatch[1]) {
      const saved=await db.prepare(`UPDATE personal_templates SET content=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND owner_id=? AND json_extract(content,'$.version') IS ? RETURNING id`)
        .bind(content,id,user.id,body.version ?? null).first();
      if (!saved) throw new HttpError(409,"共享模板已更新，请重新打开后编辑，或另存为新模板。");
      return json({id,...template,personal:true});
    }
    const statement = personalMatch[1]
      ? db.prepare("UPDATE personal_templates SET content=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_id=? RETURNING id").bind(content,id,user.id)
      : user.publicGuest ? db.prepare("INSERT INTO personal_templates (id,owner_id,content) VALUES (?,?,?) RETURNING id").bind(id,user.id,content)
      : db.prepare(`INSERT INTO personal_templates (id,owner_id,content)
          SELECT ?,?,? WHERE (SELECT count(*) FROM personal_templates WHERE owner_id=?)<12 RETURNING id`).bind(id,user.id,content,user.id);
    if (!await statement.first()) throw new HttpError(personalMatch[1] ? 404 : 409,personalMatch[1] ? "个人模板不存在。" : "个人模板最多保存 12 个。");
    return json({id,...template,personal:true});
  }
  if (path === "/api/projects" && method === "GET") {
    return json(await rows(db,"SELECT id,title,revision,updated_at FROM projects WHERE owner_id=? AND deleted_at IS NULL ORDER BY updated_at DESC",user.id));
  }
  const reviewMatch = path.match(/^\/api\/projects\/([a-f0-9-]{36})\/versions\/([a-f0-9-]{36})\/review$/i);
  if (reviewMatch && method==="POST") return reviewLessonVersion(request,env,user,...reviewMatch.slice(1));
  const versionMatch = path.match(/^\/api\/projects\/([a-f0-9-]{36})\/versions(?:\/([a-f0-9-]{36})(\/video)?)?$/i);
  if (versionMatch && method==="GET") return lessonVersions(request,env,user,...versionMatch.slice(1));
  const projectMatch = path.match(/^\/api\/projects\/([^/]+)$/);
  if (projectMatch && idPattern.test(projectMatch[1])) {
    const id = projectMatch[1];
    if (method === "GET") {
      const row = await db.prepare("SELECT id,title,content,revision,updated_at FROM projects WHERE id=? AND owner_id=? AND deleted_at IS NULL").bind(id,user.id).first();
      if (!row) throw new HttpError(404,"项目不存在。");
      return json(projectResponse(row));
    }
    if (method === "PUT") {
      const {title,content,revision} = await readJson(request);
      if (typeof title !== "string" || !title.trim() || title.length > 100 || !content || typeof content !== "object"
          || Array.isArray(content) || !Number.isSafeInteger(revision) || revision < 0) throw new HttpError(400,"项目数据不完整。");
      await register(db,user);
      const serialized = JSON.stringify(content);
      const statement = revision === 0
        ? db.prepare("INSERT INTO projects (id,owner_id,title,content) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING revision").bind(id,user.id,title.trim(),serialized)
        : db.prepare("UPDATE projects SET title=?,content=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_id=? AND deleted_at IS NULL AND revision=? RETURNING revision")
            .bind(title.trim(),serialized,id,user.id,revision);
      const saved = await statement.first();
      if (!saved) throw new HttpError(409,"项目已有新版本，请重新打开项目后再编辑。");
      return json(saved);
    }
  }
  if (path === "/api/models" && method === "GET") {
    return json((await rows(db,"SELECT id,config,secret IS NOT NULL AS has_key,updated_at FROM models WHERE owner_id=? ORDER BY updated_at DESC",user.id)).map(modelResponse));
  }
  const modelMatch = path.match(/^\/api\/models\/([^/]+)$/);
  if (modelMatch && idPattern.test(modelMatch[1]) && method === "PUT") {
    const id = modelMatch[1];
    const body = await readJson(request);
    const config = validateConfig(body);
    const key = body.key;
    if (key !== undefined && (typeof key !== "string" || key.length > 4096)) throw new HttpError(400,"API Key 格式不正确。");
    const clearKey = !!body.clearKey || config.auth === "无鉴权";
    const encrypted = !clearKey && key?.trim() ? await protect(key.trim(),user.id,id,env) : null;
    await register(db,user);
    const row = await db.prepare(`INSERT INTO models (id,owner_id,config,secret) VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET config=excluded.config,updated_at=CURRENT_TIMESTAMP,
      secret=CASE WHEN ? THEN NULL ELSE COALESCE(excluded.secret,secret) END WHERE owner_id=excluded.owner_id
      RETURNING id,config,secret IS NOT NULL AS has_key,updated_at`).bind(id,user.id,JSON.stringify(config),encrypted,Number(clearKey)).first();
    if (!row) throw new HttpError(404,"模型配置不存在。");
    return json(modelResponse(row));
  }
  throw new HttpError(404,"接口不存在。");
}
async function adminApi(request,path,user,env) {
  const db = env.DB;
  if (path === "/api/admin/voice" && request.method === "POST") return saveVoice(request,env);
  if (path === "/api/admin/video-prompt" && request.method === "PUT") return saveGlobalVideoPrompt(request,env);
  if (path === "/api/admin/media" && request.method === "POST") {
    const bucket = mediaBucket(env);
    const name = (new URL(request.url).searchParams.get("name") || "video.mp4").trim().slice(-120) || "video.mp4";
    const ext = name.split(".").pop()?.toLowerCase() || "";
    if (!Object.hasOwn(mediaTypes,ext)) throw new HttpError(400,"只支持 mp4、webm、mov、m4v 格式的视频文件。");
    if (Number(request.headers.get("content-length") || 0) > mediaLimit) throw new HttpError(413,"视频文件请控制在 64MB 以内。");
    const body = await request.arrayBuffer();
    if (!body.byteLength) throw new HttpError(400,"视频文件是空的。");
    if (body.byteLength > mediaLimit) throw new HttpError(413,"视频文件请控制在 64MB 以内。");
    const key = "tpl/" + Date.now().toString(36) + "-" + crypto.randomUUID().slice(0,8) + "." + ext;
    await bucket.put(key,body,{httpMetadata:{contentType:mediaTypes[ext]}});
    return json({url:"/api/media/" + key + mediaNameMark + encodeURIComponent(name),name,size:body.byteLength,type:mediaTypes[ext]});
  }
  if (path === "/api/admin/templates" && request.method === "GET") {
    await templateStore(db);
    return json(await rows(db,`SELECT ${templateFields} FROM templates ORDER BY sort,created_at`));
  }
  if (path === "/api/admin/templates" && request.method === "POST") {
    const template = validateTemplate(await readJson(request));
    await templateStore(db);
    const total = (await db.prepare("SELECT count(*) AS total FROM templates").bind().first())?.total || 0;
    if (total >= maxTemplates) throw new HttpError(409,"模板数量已达上限，" + maxTemplates + " 个。");
    const last = (await db.prepare("SELECT coalesce(max(sort),-1) AS value FROM templates").bind().first())?.value ?? -1;
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO templates (id,name,description,kind,bg,ink,accent,doc,doc_name,media,production,sort,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,template.name,template.description,template.kind,template.bg,
      template.ink,template.accent,template.doc,template.doc_name,template.media,template.production,last + 1,Date.now()).run();
    return json({id,...template});
  }
  const templateUpdate = path.match(/^\/api\/admin\/templates\/([^/]+)\/update$/);
  if (templateUpdate && request.method === "POST") {
    const id = decodeURIComponent(templateUpdate[1]);
    const template = validateTemplate(await readJson(request));
    await templateStore(db);
    const previous = await db.prepare("SELECT media FROM templates WHERE id=?").bind(id).first();
    const updated = await db.prepare(`UPDATE templates SET name=?,description=?,kind=?,bg=?,ink=?,accent=?,
      doc=?,doc_name=?,media=?,production=? WHERE id=? RETURNING id`).bind(template.name,template.description,template.kind,
      template.bg,template.ink,template.accent,template.doc,template.doc_name,template.media,template.production,id).first();
    if (!updated) throw new HttpError(404,"模板不存在。");
    if (previous?.media && previous.media !== template.media) await dropMedia(env,previous.media);
    return json({id,...template});
  }
  const templateMatch = path.match(/^\/api\/admin\/templates\/([^/]+)\/delete$/);
  if (templateMatch && request.method === "POST") {
    await readJson(request);
    await templateStore(db);
    const total = (await db.prepare("SELECT count(*) AS total FROM templates").bind().first())?.total || 0;
    if (total <= 1) throw new HttpError(409,"至少需要保留一个模板。");
    const removed = await db.prepare("DELETE FROM templates WHERE id=? RETURNING id,media").bind(decodeURIComponent(templateMatch[1])).first();
    if (!removed) throw new HttpError(404,"模板不存在。");
    await dropMedia(env,removed.media);
    return json({deleted:true});
  }
  if (path === "/api/admin/users" && request.method === "GET") {
    const members = await rows(db,`SELECT users.id,users.name,users.email,users.joined_at,auth_accounts.username,
      (SELECT count(*) FROM projects WHERE owner_id=users.id) AS projects,
      (SELECT count(*) FROM models WHERE owner_id=users.id) AS models
      FROM users LEFT JOIN auth_accounts ON auth_accounts.user_id=users.id
      WHERE users.email NOT LIKE ? ORDER BY users.joined_at DESC`,captureEmailPattern);
    return json(await Promise.all(members.map(async ({username,...member}) => ({...member,...await accountState(env,username)}))));
  }
  if (path === "/api/admin/users" && request.method === "POST") {
    const {name,email,password} = await readJson(request);
    const address = emailAddress(email);
    if (typeof name !== "string" || !name.trim() || name.trim().length > 100) throw new HttpError(400,"请填写成员姓名。");
    if (!address) throw new HttpError(400,"请输入有效的成员邮箱。");
    if (!validPassword(password)) throw new HttpError(400,"密码需要为 12 至 256 个字符。");
    if (await db.prepare("SELECT 1 FROM auth_accounts WHERE username=?").bind(address).first()) throw new HttpError(409,"该邮箱已有站点账号。");
    const id = crypto.randomUUID();
    const salt = to64(crypto.getRandomValues(new Uint8Array(16)));
    await register(db,{id,email:address,name:name.trim()});
    const created = await db.prepare(`INSERT INTO auth_accounts (username,user_id,role,salt,password_hash)
      VALUES (?,?,'member',?,?) ON CONFLICT DO NOTHING RETURNING user_id`).bind(address,id,salt,await passwordHash(env,password,salt)).first();
    if (!created) {
      await db.prepare("DELETE FROM users WHERE id=?").bind(id).run();
      throw new HttpError(409,"该邮箱已有站点账号。");
    }
    return json({id,name:name.trim(),email:address});
  }
  const control = path.match(/^\/api\/admin\/users\/([^/]+)\/(access|unlock|delete)$/);
  if (control && request.method === "POST") {
    const id = decodeURIComponent(control[1]);
    const member = await db.prepare("SELECT id,name,email FROM users WHERE id=? AND email NOT LIKE ?").bind(id,captureEmailPattern).first();
    if (!member) throw new HttpError(404,"用户不存在。");
    const account = await db.prepare("SELECT username,role FROM auth_accounts WHERE user_id=?").bind(id).first();
    if (control[2] !== "unlock" && id === user.id) throw new HttpError(409,"不能操作当前登录的账号。");
    if (control[2] === "delete") {
      await readJson(request);
      if (!account) throw new HttpError(409,"该用户尚未激活站点账号。");
      if (id===publicMemberId) throw new HttpError(409,"共享账号包含全部生成记录，不能直接删除。");
      if (account.role === "admin") throw new HttpError(409,"不能删除管理员账号。");
      await db.batch([
        db.prepare("DELETE FROM key_access WHERE owner_id=? OR admin_id=? OR model_id IN (SELECT id FROM models WHERE owner_id=?)").bind(id,id,id),
        db.prepare("DELETE FROM models WHERE owner_id=?").bind(id),
        db.prepare("DELETE FROM projects WHERE owner_id=?").bind(id),
        db.prepare("DELETE FROM auth_sessions WHERE user_id=?").bind(id),
        db.prepare("DELETE FROM auth_accounts WHERE user_id=?").bind(id),
        db.prepare("DELETE FROM auth_invitations WHERE claimed_by=? OR email=?").bind(id,member.email),
        db.prepare("DELETE FROM auth_attempts WHERE bucket IN (?,?,?)")
          .bind(await accountBucketOf(env,account.username),await blockBucket(env,account.username),await pepperSignature(env,"account:" + account.username + ":audit")),
        db.prepare("DELETE FROM users WHERE id=?").bind(id)
      ]);
      return json({deleted:true});
    }
    if (!account) throw new HttpError(409,"该用户尚未激活站点账号。");
    if (control[2] === "unlock") {
      await readJson(request);
      await db.prepare("DELETE FROM auth_attempts WHERE bucket=?").bind(await accountBucketOf(env,account.username)).run();
      return json({unlocked:true});
    }
    const {blocked} = await readJson(request);
    if (typeof blocked !== "boolean") throw new HttpError(400,"请提供账号状态。");
    const gate = await blockBucket(env,account.username);
    if (blocked) {
      await db.batch([
        db.prepare(`INSERT INTO auth_attempts (bucket,attempts,until_at) VALUES (?,1,?)
          ON CONFLICT(bucket) DO UPDATE SET attempts=1,until_at=excluded.until_at`).bind(gate,blockedForever),
        db.prepare("DELETE FROM auth_sessions WHERE user_id=?").bind(id)
      ]);
    } else {
      await db.prepare("DELETE FROM auth_attempts WHERE bucket=?").bind(gate).run();
    }
    return json({blocked});
  }
  const overview = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (overview && request.method === "GET") {
    const id = decodeURIComponent(overview[1]);
    const member = await db.prepare("SELECT id FROM users WHERE id=? AND email NOT LIKE ?").bind(id,captureEmailPattern).first();
    if (!member) throw new HttpError(404,"用户不存在。");
    const account = await db.prepare("SELECT username FROM auth_accounts WHERE user_id=?").bind(id).first();
    const [projects,models,access] = await Promise.all([
      rows(db,"SELECT id,title,revision,updated_at,deleted_at FROM projects WHERE owner_id=? ORDER BY updated_at DESC",id),
      rows(db,"SELECT id,config,secret IS NOT NULL AS has_key,updated_at FROM models WHERE owner_id=? ORDER BY updated_at DESC",id),
      rows(db,`SELECT key_access.model_id,key_access.accessed_at,users.name AS admin
        FROM key_access JOIN users ON users.id=key_access.admin_id WHERE owner_id=? ORDER BY key_access.id DESC LIMIT 100`,id)
    ]);
    return json({projects,models:models.map(modelResponse),access,...await accountState(env,account?.username)});
  }
  const adminVideo = path.match(/^\/api\/admin\/projects\/([^/]+)\/versions\/([^/]+)\/video$/);
  if (adminVideo && request.method==="GET" && idPattern.test(adminVideo[1]) && idPattern.test(adminVideo[2])) {
    await versionStore(db);
    const version = await db.prepare("SELECT v.id FROM lesson_versions v JOIN projects p ON p.id=v.project_id WHERE p.id=? AND v.id=? AND p.deleted_at IS NOT NULL")
      .bind(adminVideo[1],adminVideo[2]).first();
    if (!version) throw new HttpError(404,"成片不存在。");
    return mediaResponse(request,"/api/media/lesson/"+version.id+".mp4",env);
  }
  const project = path.match(/^\/api\/admin\/projects\/([^/]+)$/);
  if (project && idPattern.test(project[1]) && request.method === "GET") {
    const row = await db.prepare("SELECT id,title,content,revision,updated_at,deleted_at FROM projects WHERE id=?").bind(project[1]).first();
    if (!row) throw new HttpError(404,"项目不存在。");
    if (row.deleted_at) {
      await versionStore(db);
      row.versions = await rows(db,"SELECT id,created_at FROM lesson_versions WHERE project_id=? ORDER BY created_at DESC,rowid DESC",row.id);
      row.batch = await db.prepare("SELECT status,error FROM lesson_batch_items WHERE project_id=?").bind(row.id).first();
    }
    return json(projectResponse(row));
  }
  const model = path.match(/^\/api\/admin\/models\/([^/]+)\/key$/);
  if (model && idPattern.test(model[1]) && request.method === "POST") {
    await readJson(request);
    const row = await db.prepare("SELECT owner_id,secret FROM models WHERE id=?").bind(model[1]).first();
    if (!row?.secret) throw new HttpError(404,"该配置没有存储 API Key。");
    const key = await reveal(row.secret,row.owner_id,model[1],env);
    await db.prepare("INSERT INTO key_access (admin_id,owner_id,model_id) VALUES (?,?,?)").bind(user.id,row.owner_id,model[1]).run();
    return json({key});
  }
  throw new HttpError(404,"接口不存在。");
}
function escapeHtml(value) {
  const entities = {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
  return String(value).replace(/[&<>"']/g,character => entities[character]);
}
function fillTemplate(template,values) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g,(_,name) => values[name] ?? "");
}
function page(body,type = "text/html",status = 200) {
  return new Response(body,{status,headers:{
    ...noCache,"Content-Type":type + "; charset=utf-8","Referrer-Policy":"no-referrer",
    "Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self' https: blob:; img-src 'self' data: https:; object-src 'none'; base-uri 'none'; form-action 'self'"
  }});
}
function logoutForm(area,label = "退出登录",classes = "header-exit") {
  return `<form action="/logout?area=${area}" method="post" target="_top"><button class="${classes}" type="submit">${label}</button></form>`;
}
function accountForm(action,area,label,publicPassword = "") {
  const publicFields = publicPassword ? `<p class="hint">账号 <strong>${publicUsername}</strong> · 密码 <strong>${escapeHtml(publicPassword)}</strong></p><p class="hint">使用 user 登录后，所有使用该账号的人都能查看、修改和删除生成记录。</p>` : "";
  const usernameValue = publicPassword ? ` value="${publicUsername}"` : "";
  const passwordValue = publicPassword ? ` value="${escapeHtml(publicPassword)}"` : "";
  const fields = action === "login"
    ? `<label>账号<input name="username" autocomplete="username" placeholder="账号或邮箱" required maxlength="254"${usernameValue}></label>`
    : action === "register" ? '<label>姓名<input name="name" autocomplete="name" required maxlength="100"></label>' : "";
  const password = '<label>密码<input name="password" type="password" autocomplete="' +
    (action === "login" ? 'current-password' : 'new-password') + '" required maxlength="256"' +
    (action === "login" ? passwordValue : ' minlength="12" placeholder="至少 12 个字符"') + '></label>';
  const confirm = action === "login" ? "" : '<label>确认密码<input name="confirm" type="password" autocomplete="new-password" required minlength="12" maxlength="256"></label>';
  const remember = action === "login" ? '<label class="check"><input name="remember" type="checkbox" value="on"> 保持登录 7 天</label>' : "";
  return `<form id="account-form" class="account-form" action="/api/auth/${action}" method="post" data-action="${action}" data-area="${area}">
    ${publicFields}${fields}${password}${confirm}${remember}<p id="account-status" class="notice" role="status"></p>
    <button class="primary" type="submit">${label}</button></form>`;
}
async function loginPage(user,env,denied = false) {
  const heading = denied ? "当前账号没有管理权限" : user ? "确认登录账号" : "登录";
  const description = denied ? "请切换到管理员账号，再进入管理端。"
    : user ? "这是当前浏览器已登录的账号，可以继续，也可以退出后换一个账号。"
    : "管理员和成员都从这里登录，进入后按账号身份显示对应页面。";
  const account = user
    ? `<div class="auth-account"><span class="account-avatar" aria-hidden="true">${escapeHtml(Array.from(user.name.trim() || user.email)[0])}</span><div><strong>${escapeHtml(user.name)}</strong><small class="hint">${escapeHtml(user.email)}</small></div></div>`
    : "";
  const switchAccount = logoutForm(user?.admin ? "admin" : "user","退出并切换账号",denied ? "primary" : "");
  const ownerReady = !user && await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE role='admin'").bind().first();
  const publicAccount = !user && env.LESSON_PUBLIC_LOGIN_PASSWORD && await env.DB.prepare(
    "SELECT 1 FROM auth_accounts WHERE username=? AND user_id=? AND role='member'"
  ).bind(publicUsername,publicMemberId).first();
  const actions = denied ? switchAccount
    : user ? `<a class="auth-button primary" href="${user.admin ? "/admin" : "/"}">${user.admin ? "进入管理端" : "进入工作台"}</a>` +
        (user.admin ? '<a class="auth-button" href="/">进入用户端</a>' : "") + switchAccount
    : accountForm("login","user","登录",publicAccount ? env.LESSON_PUBLIC_LOGIN_PASSWORD : "") +
      (ownerReady ? "" : '<a class="auth-home" href="/setup-owner">首次启用管理员账号</a>');
  return page(fillTemplate(assets[adminLoginPath].body,{
    PAGE_TITLE:denied ? "权限不足" : "登录",AREA:"进入工作台",
    AREA_DESCRIPTION:"同一个登录入口，管理员和成员各进各的页面。",
    HOME_LINK:"",HEADING:heading,DESCRIPTION:description,ACCOUNT:account,ACTIONS:actions
  }),"text/html",denied ? 403 : 200);
}
async function ownerSetup(request,env) {
  const owner = signedUser(request,env);
  const ready = await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE role='admin'").bind().first();
  if (ready) return new Response(null,{status:302,headers:{...noCache,Location:userLoginPath}});
  const actions = owner?.admin
    ? accountForm("setup-owner","admin","启用 admin 账号")
    : '<a class="auth-button primary" href="/signin-with-chatgpt?return_to=%2Fsetup-owner" target="_top">确认现有站点所有者</a>';
  return page(fillTemplate(assets[adminLoginPath].body,{
    PAGE_TITLE:"首次启用管理员",AREA:"管理端",AREA_DESCRIPTION:"管理用户、项目和模型接口。",
    HOME_LINK:'<a class="auth-home" href="/login">返回登录</a>',HEADING:"首次启用管理员",
    DESCRIPTION:"验证现有站点所有者后，为 admin 设置新密码。该步骤只需完成一次。",
    ACTIONS:actions
  }));
}
function registrationPage() {
  return page(fillTemplate(assets[adminLoginPath].body,{
    PAGE_TITLE:"激活账号",AREA:"用户端",AREA_DESCRIPTION:"制作讲解视频，保存项目和模型配置。",
    HOME_LINK:'<a class="auth-home" href="/login">返回登录</a>',HEADING:"激活站点账号",
    DESCRIPTION:"使用管理员邀请时填写的邮箱登录。请先设置姓名和密码。",
    ACTIONS:accountForm("register","user","激活并登录")
  }));
}
export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/(admin(?:\/login)?|login)\/$/,"/$1");
    try {
      if (path === "/logout" && request.method === "POST") return await signOut(request,env);
      if (path === "/register" && request.method === "GET") return registrationPage();
      if (path === "/setup-owner" && request.method === "GET") return await ownerSetup(request,env);
      const user = await sessionUser(request,env);
      if (path.startsWith("/api/auth/")) return await authApi(request,path,user,env);
      if (path.startsWith("/api/")) {
        if (!user) throw new HttpError(401,"请先登录站点账号。");
        return await api(request,path,user,env);
      }
      if (path === adminLoginPath) return new Response(null,{status:302,headers:{...noCache,Location:userLoginPath}});
      if (request.method === "GET" && path === userLoginPath) {
        return await loginPage(user,env);
      }
      if (request.method === "GET" && adminPages.has(path)) {
        if (!user) return new Response(null,{status:302,headers:{...noCache,Location:userLoginPath}});
        if (!user.admin) return await loginPage(user,env,true);
        return page(fillTemplate(assets[path].body,{
          ACCOUNT_NAME:escapeHtml(user.name),ACCOUNT_EMAIL:escapeHtml(user.email),LOGOUT_FORM:logoutForm("admin")
        }));
      }
      if (adminScripts.has(path) && !user?.admin) {
        return new Response("需要管理员权限。",{status:user ? 403 : 401,headers:noCache});
      }
      if (path === "/" && request.method === "GET") {
        if (!user) return new Response(null,{status:302,headers:{...noCache,Location:userLoginPath}});
        return page(fillTemplate(assets[path].body,{
          ACCOUNT_NAME:escapeHtml(user.name),LOGOUT_FORM:logoutForm("user")
        }));
      }
      const asset = Object.hasOwn(assets,path) ? assets[path] : null;
      if (!asset || request.method !== "GET") return new Response("页面不存在。",{status:404,headers:noCache});
      return page(asset.body,asset.type);
    } catch (error) {
      return error instanceof HttpError ? json({error:error.message},error.status) : json({error:"服务器处理失败，请稍后重试。"},500);
    }
  }
};
