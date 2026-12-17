import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {randomBytes,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import worker,{ensurePublicMember,runNextLesson} from "../dist/server/index.js";

// 演示口令只从 .env.local 读取（该文件不入库），源码里不保留任何明文口令。
try { process.loadEnvFile(fileURLToPath(new URL("../.env.local",import.meta.url))); } catch {}

const db = new DatabaseSync(":memory:");
for (const file of ["0000_workspaces","0001_site_accounts","0003_video_jobs"]) {
  db.exec(await readFile(new URL("../drizzle/" + file + ".sql",import.meta.url),"utf8"));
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
// 对象存储（线上 R2、本地 .media/ 目录）的内存替身，只覆盖 worker 用到的四个方法。
const mediaFiles = new Map();
const mediaStore = () => ({
  async put(key,data,options = {}) {
    const buffer = Buffer.from(data);
    mediaFiles.set(key,{buffer,type:options.httpMetadata?.contentType || "application/octet-stream"});
    return {size:buffer.byteLength,httpMetadata:{contentType:mediaFiles.get(key).type}};
  },
  async head(key) {
    const item = mediaFiles.get(key);
    return item ? {size:item.buffer.byteLength,httpMetadata:{contentType:item.type}} : null;
  },
  async get(key,options) {
    const item = mediaFiles.get(key);
    if (!item) return null;
    const offset = options?.range?.offset ?? 0;
    const length = Math.min(options?.range?.length ?? item.buffer.length,item.buffer.length - offset);
    return {size:item.buffer.length,range:{offset,length},httpMetadata:{contentType:item.type},
      body:new Response(item.buffer.subarray(offset,offset + length)).body};
  },
  async delete(key) { mediaFiles.delete(key); }
});
const env = {
  DB:{prepare:statement,batch:async (statements) => {
    db.exec("BEGIN");
    try {
      const results = statements.map(item => item.execute());
      db.exec("COMMIT");
      return results;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }},
  MEDIA:mediaStore(),
  KNOWLEDGE_OWNER_EMAIL:"owner@example.com",
  KNOWLEDGE_KEY_ENCRYPTION:randomBytes(32).toString("base64"),
  KNOWLEDGE_AUTH_PEPPER:randomBytes(32).toString("base64")
};
const origin = "https://demo.example";
const sessions = new Map();
async function request(path,user = null,method = "GET",data,options = {}) {
  const headers = {};
  if (sessions.has(user)) headers.cookie = sessions.get(user);
  if (options.cookie) headers.cookie = options.cookie;
  if (options.owner) {
    headers["oai-authenticated-user-id"] = "original-owner";
    headers["oai-authenticated-user-email"] = "owner@example.com";
  }
  if (data) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers.Origin = options.origin || origin;
  const response = await worker.fetch(new Request(origin + path,{
    method,headers,body:data && JSON.stringify(data),signal:options.signal
  }),env);
  const body = response.headers.get("content-type")?.includes("application/json") ? await response.json() : await response.text();
  return {status:response.status,body,headers:response.headers};
}
function useSession(result,name) {
  assert.equal(result.status,200,JSON.stringify(result.body));
  const cookie = result.headers.get("set-cookie");
  for (const part of ["Secure","HttpOnly","SameSite=Lax","Path=/"]) assert.ok(cookie.includes(part));
  sessions.set(name,cookie.split(";")[0]);
}
async function uploadMedia(name,user,data = Buffer.from("fake-mp4-payload-0123456789")) {
  const headers = {"Content-Type":"video/mp4",Origin:origin};
  if (sessions.has(user)) headers.cookie = sessions.get(user);
  const response = await worker.fetch(new Request(origin + "/api/admin/media?name=" + encodeURIComponent(name),{
    method:"POST",headers,body:data
  }),env);
  const text = await response.text();
  let body = text;
  try { body = JSON.parse(text); } catch {}
  return {status:response.status,body};
}
async function fetchMedia(path,user,range) {
  const headers = {};
  if (sessions.has(user)) headers.cookie = sessions.get(user);
  if (range) headers.Range = range;
  const response = await worker.fetch(new Request(origin + path,{method:"GET",headers}),env);
  return {status:response.status,buffer:Buffer.from(await response.arrayBuffer()),headers:response.headers};
}
assert.equal((await request("/",null)).headers.get("location"),"/login");
assert.equal((await request("/admin",null)).headers.get("location"),"/login");
assert.equal((await request("/admin/login",null)).headers.get("location"),"/login");
assert.equal((await request("/api/me",null)).status,401);
assert.equal((await request("/api/me",null,"GET",undefined,{owner:true})).status,401);
const loginForm = await request("/login");
assert.equal(loginForm.status,200);
assert.match(loginForm.body,/name="username"/);
assert.doesNotMatch(loginForm.body,/signin-with-chatgpt/);
assert.doesNotMatch(loginForm.body,/管理端登录/);
assert.doesNotMatch(loginForm.body,/用户端登录/);
assert.match((await request("/setup-owner")).body,/确认现有站点所有者/);
const ownerPassword = randomUUID();
assert.equal((await request("/api/auth/setup-owner",null,"POST",{password:ownerPassword})).status,403);
db.prepare("INSERT INTO users (id,email,name) VALUES (?,?,?)").run("original-owner","owner@example.com","Existing owner");
const legacyId = randomUUID();
db.prepare("INSERT INTO projects (id,owner_id,title,content) VALUES (?,?,?,?)").run(legacyId,"original-owner","Original project",'{"source":"existing data"}');
const setup = await request("/api/auth/setup-owner",null,"POST",{password:ownerPassword},{owner:true});
useSession(setup,"admin");
assert.equal((await request("/api/projects/" + legacyId,"admin")).body.content.source,"existing data");
assert.equal((await request("/api/auth/setup-owner",null,"POST",{password:ownerPassword},{owner:true})).status,409);
assert.equal((await request("/setup-owner")).headers.get("location"),"/login");
assert.doesNotMatch((await request("/login")).body,/首次启用管理员账号/);
assert.equal((await request("/admin","admin")).headers.get("cache-control"),"no-store");
assert.match((await request("/admin","admin")).body,/邀请用户/);
assert.equal((await request("/api/auth/invitations",null,"POST",{email:"member@example.com"})).status,403);

const passwords = {};
for (const user of ["member","colleague"]) {
  const email = user + "@example.com";
  const result = await request("/api/auth/invitations","admin","POST",{email});
  const code = result.body.path.split("#")[1];
  const form = {code,name:user,password:randomUUID()};
  passwords[user] = form.password;
  const registered = await request("/api/auth/register",null,"POST",form);
  useSession(registered,user);
  assert.equal((await request("/api/auth/register",null,"POST",form)).status,410);
}
assert.equal((await request("/admin","member")).status,403);
assert.equal((await request("/js/admin.js",null)).status,401);
assert.equal((await request("/js/admin.js","member")).status,403);
assert.match((await request("/","member")).body,/action="\/logout\?area=user"/);
assert.equal((await request("/api/auth/invitations","member","POST",{email:"x@example.com"})).status,403);
const memberId = (await request("/api/me","member")).body.id;
const id = randomUUID();
const project = {title:"完整讲解稿",content:{source:"会员私有稿件",draft:[{script:"讲解正文"}]},revision:0};
assert.equal((await request("/api/projects/" + id,"member","PUT",project)).body.revision,1);
assert.equal((await request("/api/projects/" + id,"colleague")).status,404);
assert.equal((await request("/api/projects/" + id,"colleague","PUT",{...project,revision:1})).status,409);
assert.equal((await request("/api/projects/" + id,"member","PUT",project)).status,409);
assert.equal((await request("/api/projects/" + id,"member","PUT",{...project,revision:1},{origin:"https://elsewhere.example"})).status,403);
assert.equal((await request("/api/admin/projects/" + id,"admin")).body.content.source,project.content.source);
const model = randomUUID();
const key = "mock-" + randomUUID();
const config = {name:"测试视频模型",model:"mock-v1",endpoint:"https://example.com/video",auth:"Bearer Token",mode:"direct",body:"{}",output:"url"};
const saved = await request("/api/models/" + model,"member","PUT",{...config,key});
assert.equal(saved.body.hasKey,true);
assert.ok(!JSON.stringify(saved.body).includes(key));
assert.notEqual(db.prepare("SELECT secret FROM models WHERE id=?").get(model).secret,key);
assert.notEqual(db.prepare("SELECT password_hash FROM auth_accounts WHERE username='admin'").get().password_hash,ownerPassword);
assert.equal((await request("/api/models","colleague")).body.length,0);
assert.equal((await request("/api/admin/models/" + model + "/key","member","POST",{})).status,403);
assert.equal((await request("/api/models/" + model,"colleague","PUT",{...config,key:"other"})).status,404);
assert.equal((await request("/api/models/" + model,"member","PUT",config)).body.hasKey,true);
const read = await request("/api/admin/models/" + model + "/key","admin","POST",{});
assert.equal(read.body.key,key);
assert.equal(read.headers.get("cache-control"),"no-store");
assert.equal((await request("/api/admin/users/" + memberId,"admin")).body.access.length,1);
db.prepare("INSERT INTO users (id,email,name) VALUES (?,?,?)").run("capture","sites-shared-capture+test@sites.invalid","Sites Shared Capture");
assert.equal((await request("/api/admin/users","admin")).body.length,3);
assert.equal((await request("/api/admin/users/capture","admin")).status,404);

assert.equal((await request("/logout?area=user","member","POST",undefined,{origin:"https://elsewhere.example"})).status,403);
const logout = await request("/logout?area=user","member","POST");
assert.equal(logout.status,303);
assert.equal(logout.headers.get("location"),"/login");
assert.match(logout.headers.get("set-cookie"),/Max-Age=0/);
assert.equal((await request("/api/models","member")).status,401);
const again = await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member});
useSession(again,"member");
assert.equal(again.body.destination,"/");
const memberWithAdminArea = await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member,area:"admin"});
assert.equal(memberWithAdminArea.status,200);
assert.equal(memberWithAdminArea.body.destination,"/");
assert.equal((await request("/api/models","member")).body[0].hasKey,true);
const adminLogin = await request("/api/auth/login",null,"POST",{username:"admin",password:ownerPassword});
useSession(adminLogin,"admin");
assert.equal(adminLogin.body.destination,"/admin");
for (let attempt = 1;attempt <= 4;attempt++) {
  assert.equal((await request("/api/auth/login",null,"POST",{username:"admin",password:"Incorrect password"})).status,attempt === 4 ? 429 : 401);
}
assert.equal((await request("/api/auth/login",null,"POST",{username:"admin",password:ownerPassword})).status,429);

const adminId = (await request("/api/me","admin")).body.id;
assert.equal((await request("/api/admin/users/" + adminId + "/unlock","admin","POST",{})).body.unlocked,true);
assert.equal((await request("/api/auth/login",null,"POST",{username:"admin",password:ownerPassword})).status,200);
assert.equal((await request("/api/admin/users/" + adminId + "/access","admin","POST",{blocked:true})).status,409);
assert.equal((await request("/api/admin/users/" + memberId + "/access","admin","POST",{blocked:true})).body.blocked,true);
assert.equal((await request("/api/models","member")).status,401);
const blockedLogin = await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member});
assert.equal(blockedLogin.status,403);
assert.match(blockedLogin.body.error,/已被停用/);
assert.equal((await request("/api/admin/users","admin")).body.find(user => user.id === memberId).blocked,true);
assert.equal((await request("/api/admin/users/" + memberId,"admin")).body.blocked,true);
assert.equal((await request("/api/admin/users/" + memberId + "/access","admin","POST",{blocked:false})).body.blocked,false);
assert.equal((await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member})).status,200);
for (let attempt = 1;attempt <= 4;attempt++) {
  assert.equal((await request("/api/auth/login",null,"POST",{username:"member@example.com",password:"wrong password"})).status,attempt === 4 ? 429 : 401);
  const state = (await request("/api/admin/users/" + memberId,"admin")).body;
  assert.equal(state.attempts,attempt);
  assert.equal(state.lockedUntil !== null,attempt === 4);
}
assert.ok((await request("/api/admin/users","admin")).body.find(user => user.id === memberId).lockedUntil > Date.now());
assert.equal((await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member})).status,429);
assert.equal((await request("/api/admin/users/" + memberId + "/unlock","admin","POST",{})).body.unlocked,true);
assert.equal((await request("/api/admin/users","admin")).body.find(user => user.id === memberId).lockedUntil,null);
assert.equal((await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member})).status,200);
const restored = await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member});
useSession(restored,"member");
assert.equal((await request("/api/admin/users/" + memberId + "/access","member","POST",{blocked:true})).status,403);

assert.equal((await request("/api/admin/users","member","POST",{name:"新成员",email:"new@example.com",password:"member-pass-123456"})).status,403);
assert.equal((await request("/api/admin/users","admin","POST",{name:"新成员",email:"bad-email",password:"member-pass-123456"})).status,400);
assert.equal((await request("/api/admin/users","admin","POST",{name:"新成员",email:"new@example.com",password:"short"})).status,400);
assert.equal((await request("/api/admin/users","admin","POST",{name:"新成员",email:"member@example.com",password:"member-pass-123456"})).status,409);
const created = await request("/api/admin/users","admin","POST",{name:"新成员",email:"new@example.com",password:"member-pass-123456"});
assert.equal(created.status,200);
assert.match(created.body.id,/^[a-f0-9-]{36}$/i);
const createdLogin = await request("/api/auth/login",null,"POST",{username:"new@example.com",password:"member-pass-123456"});
useSession(createdLogin,"created");
const createdProject = randomUUID();
assert.equal((await request("/api/projects/" + createdProject,"created","PUT",{title:"新账号的项目",content:{source:"测试"},revision:0})).status,200);
assert.equal((await request("/api/admin/users","admin")).body.some(user => user.id === created.body.id),true);
assert.equal((await request("/api/admin/users/" + created.body.id + "/delete","admin","POST",{})).body.deleted,true);
assert.equal((await request("/api/admin/users","admin")).body.some(user => user.id === created.body.id),false);
assert.equal((await request("/api/projects/" + createdProject,"created")).status,401);
assert.equal((await request("/api/auth/login",null,"POST",{username:"new@example.com",password:"member-pass-123456"})).status,401);
assert.equal((await request("/api/admin/users/" + adminId + "/delete","admin","POST",{})).status,409);
assert.equal((await request("/api/admin/users/" + memberId + "/delete","member","POST",{})).status,403);
assert.equal((await request("/api/admin/users/" + created.body.id + "/delete","admin","POST",{})).status,404);

const seedTemplates = await request("/api/templates","admin");
assert.equal(seedTemplates.status,200);
assert.deepEqual(seedTemplates.body.map(item => item.name),["清晰课件","课堂板书","知识卡片"]);
assert.equal(seedTemplates.body.every(item => item.kind === "slide" && item.doc.length > 60 && item.doc_name),true);
assert.equal((await request("/api/templates","member")).status,200);
assert.equal((await request("/api/templates",null)).status,401);
const slideDoc = "# 暖色讲义\n\n背景 #f5eee0，正文 #3a2a1c，强调 #b8860b。单页不超过 36 字。";
const videoDoc = "# 片头视频模板\n\n1920×1080、12 秒、25fps，成片直出，无需配色。";
assert.equal((await request("/api/admin/templates","member","POST",{name:"越权模板",doc:slideDoc,bg:"#ffffff",ink:"#111111",accent:"#ff0000"})).status,403);
assert.equal((await request("/api/admin/templates","admin","POST",{name:"",doc:slideDoc,bg:"#ffffff",ink:"#111111",accent:"#ff0000"})).status,400);
assert.equal((await request("/api/admin/templates","admin","POST",{name:"暖色讲义",bg:"#f5eee0",ink:"#3a2a1c",accent:"#b8860b"})).status,400);
assert.equal((await request("/api/admin/templates","admin","POST",{name:"暖色讲义",doc:slideDoc,bg:"red",ink:"#111111",accent:"#ff0000"})).status,400);
assert.equal((await request("/api/admin/templates","admin","POST",{name:"暖色讲义",doc:slideDoc,bg:"#f5eee0",ink:"#f5eee0",accent:"#ff0000"})).status,400);
assert.equal((await request("/api/admin/templates","admin","POST",{name:"动态片头",kind:"video",doc:videoDoc,media:"javascript:alert(1)"})).status,400);
const addedTemplate = await request("/api/admin/templates","admin","POST",{name:"暖色讲义",description:"米色底与深棕文字",kind:"slide",doc:slideDoc,doc_name:"暖色讲义.md",bg:"#f5eee0",ink:"#3a2a1c",accent:"#b8860b"});
assert.equal(addedTemplate.status,200);
assert.equal(addedTemplate.body.doc_name,"暖色讲义.md");
assert.equal((await request("/api/templates","member")).body.length,4);
assert.equal((await request("/api/templates","member")).body.at(-1).doc,slideDoc);
const addedVideo = await request("/api/admin/templates","admin","POST",{name:"动态片头",description:"做好的片头成片",kind:"video",doc:videoDoc,media:"https://example.com/intro.mp4"});
assert.equal(addedVideo.status,200);
assert.equal(addedVideo.body.kind,"video");
assert.equal(addedVideo.body.bg,"#fff7f4");
// 本地视频上传：文件进对象存储，模板里只留 /api/media/ 地址
const clipPayload = Buffer.from("fake-mp4-payload-0123456789");
assert.equal((await uploadMedia("片头.mp4")).status,401);
assert.equal((await uploadMedia("片头.mp4","member")).status,403);
assert.equal((await uploadMedia("片头.avi","admin")).status,400);
const uploaded = await uploadMedia("片头 12s.mp4","admin",clipPayload);
assert.equal(uploaded.status,200);
assert.match(uploaded.body.url,/^\/api\/media\/tpl\/[a-z0-9-]+\.mp4\?name=/);
assert.equal(uploaded.body.name,"片头 12s.mp4");
assert.equal(uploaded.body.type,"video/mp4");
assert.equal(uploaded.body.size,clipPayload.length);
assert.equal(mediaFiles.size,1);
assert.equal((await fetchMedia(uploaded.body.url,null)).status,401);
const played = await fetchMedia(uploaded.body.url,"member");
assert.equal(played.status,200);
assert.equal(played.headers.get("content-type"),"video/mp4");
assert.equal(played.headers.get("accept-ranges"),"bytes");
assert.equal(played.buffer.toString(),clipPayload.toString());
const partial = await fetchMedia(uploaded.body.url,"member","bytes=0-3");
assert.equal(partial.status,206);
assert.equal(partial.headers.get("content-range"),"bytes 0-3/" + clipPayload.length);
assert.equal(partial.buffer.toString(),"fake");
assert.equal((await fetchMedia(uploaded.body.url,"member","bytes=999-")).status,416);
assert.equal((await fetchMedia("/api/media/tpl/missing.mp4","member")).status,404);
assert.equal((await fetchMedia("/api/media/tpl%2F..%2Fsecret.mp4","member")).status,400);
const localVideo = await request("/api/admin/templates","admin","POST",{name:"本地片头",description:"上传到站点的本地视频",kind:"video",doc:videoDoc,media:uploaded.body.url});
assert.equal(localVideo.status,200);
assert.equal(localVideo.body.media,uploaded.body.url);
assert.equal((await request("/api/admin/templates/" + localVideo.body.id + "/delete","admin","POST",{})).body.deleted,true);
assert.equal(mediaFiles.size,0);
assert.equal((await fetchMedia(uploaded.body.url,"member")).status,404);
const updatedTemplate = await request("/api/admin/templates/" + addedTemplate.body.id + "/update","admin","POST",{name:"暖色讲义 v2",description:"改过的说明",kind:"slide",doc:slideDoc + "\n\n## 补充\n新增了页脚说明。",doc_name:"暖色讲义-v2.md",bg:"#f5eee0",ink:"#3a2a1c",accent:"#b8860b"});
assert.equal(updatedTemplate.status,200);
assert.equal(updatedTemplate.body.name,"暖色讲义 v2");
assert.equal((await request("/api/templates","member")).body.find(item => item.id === addedTemplate.body.id).doc_name,"暖色讲义-v2.md");
assert.equal((await request("/api/admin/templates/" + randomUUID() + "/update","admin","POST",{name:"不存在的模板",kind:"slide",doc:slideDoc,bg:"#ffffff",ink:"#111111",accent:"#ff0000"})).status,404);
assert.equal((await request("/api/admin/templates/" + addedTemplate.body.id + "/delete","admin","POST",{})).body.deleted,true);
assert.equal((await request("/api/admin/templates/" + addedVideo.body.id + "/delete","admin","POST",{})).body.deleted,true);
assert.equal((await request("/api/templates","member")).body.length,3);
assert.equal((await request("/api/admin/templates/" + addedTemplate.body.id + "/delete","admin","POST",{})).status,404);
for (const item of (await request("/api/templates","admin")).body.slice(0,2)) {
  assert.equal((await request("/api/admin/templates/" + item.id + "/delete","admin","POST",{})).body.deleted,true);
}
assert.equal((await request("/api/admin/templates/" + seedTemplates.body[2].id + "/delete","admin","POST",{})).status,409);
assert.equal((await request("/admin/templates",null)).status,302);
assert.equal((await request("/admin/templates","member")).status,403);
const templatesPage = await request("/admin/templates","admin");
assert.equal(templatesPage.status,200);
assert.match(templatesPage.body,/说明文件/);
assert.match(templatesPage.body,/视频模板/);
const ownTemplate = await request("/api/templates/personal","member","POST",{
  name:"观察记录",bg:"#ffffff",ink:"#102030",accent:"#cc7733",
  production:{columns:{video:"项目名称"},layout:"text",motion:"static",imageRequired:true}
});
assert.equal(ownTemplate.status,200);
assert.ok((await request("/api/templates","member")).body.some(item=>item.id===ownTemplate.body.id && item.personal));
assert.ok(!(await request("/api/templates","colleague")).body.some(item=>item.id===ownTemplate.body.id));
assert.equal((await request("/api/templates/personal/"+ownTemplate.body.id,"colleague","POST",ownTemplate.body)).status,404);
const newUserPage = await request("/admin/users/new","admin");
assert.equal(newUserPage.status,200);
assert.match(newUserPage.body,/初始密码/);
assert.equal((await request("/admin/users/new","member")).status,403);
assert.equal((await request("/admin/invite","admin")).status,200);
assert.equal((await request("/admin/invite",null)).status,302);
assert.equal((await request("/js/admin-templates.js",null)).status,401);
assert.equal((await request("/js/admin-templates.js","member")).status,403);
assert.equal((await request("/js/admin-templates.js","admin")).status,200);
assert.equal((await request("/js/admin-api.js","member")).status,403);
assert.match((await request("/login",null)).body,/name="remember"/);
assert.match((await request("/login",null)).body,/保持登录 7 天/);
assert.equal((await request("/admin/login",null)).headers.get("location"),"/login");
const sessionOnly = await request("/api/auth/login",null,"POST",{username:"admin",password:ownerPassword,area:"admin"});
assert.equal(sessionOnly.status,200);
assert.ok(!/Max-Age/i.test(sessionOnly.headers.get("set-cookie")));
const keptLogin = await request("/api/auth/login",null,"POST",{username:"admin",password:ownerPassword,area:"admin",remember:true});
assert.equal(keptLogin.status,200);
assert.match(keptLogin.headers.get("set-cookie"),/Max-Age=604800/);
const keptByForm = await request("/api/auth/login",null,"POST",{username:"member@example.com",password:passwords.member,remember:"on"});
assert.equal(keptByForm.status,200);
assert.match(keptByForm.headers.get("set-cookie"),/Max-Age=604800/);
// 流水线必须保留“不使用模板”的出口：无模板也能只凭稿件内容生成画面。
const pipeline = await readFile(new URL("../web/js/app.js",import.meta.url),"utf8");
assert.match(pipeline,/data-template="bare"/);
assert.match(pipeline,/const bareTemplate =/);
assert.match(pipeline,/templates\.find\(template => template\.id === id\)/);
assert.match(pipeline,/content:\{workflowVersion:2,source,draft,slides,templateId,/);
assert.equal(JSON.parse(await readFile(new URL("../.openai/hosting.json",import.meta.url),"utf8")).r2,"MEDIA");
console.log("Verified independent accounts, legacy data, invitation, login lockout, login fallback, admin account control, account creation and deletion, templates with spec files and video kind, template-free pipeline, admin subpages, remembered sessions, session logout, and API Key isolation.");

const manuscript = "第一节介绍问题。\n\n第二节讲解解法。";
assert.equal((await request("/api/draft",null,"POST",{source:manuscript})).status,401);
assert.equal((await request("/api/draft","member","POST",{source:manuscript})).status,503);
assert.equal((await request("/api/draft","member","POST",{source:" "})).status,400);
const draftKey = "generated-test-key-" + randomUUID();
env.DEEPSEEK_API_KEY = draftKey;
const sections = [
  {title:"提出问题",visual:"明确需要求出的数量",script:"先来读题，看看需要求出什么。"},
  {title:"讲解解法",visual:"按步骤验算",script:"最后把结果代回题目，检查是否正确。"}
];
let completion = {choices:[{finish_reason:"stop",message:{content:JSON.stringify({draft:sections})}}]};
let providerStatus = 200;
env.DRAFT_FETCH = async (url,options) => {
  assert.equal(url,"https://token.aitoolbox.xin/v1/chat/completions");
  assert.equal(options.headers.Authorization,"Bearer " + draftKey);
  assert.equal(options.redirect,"error");
  const payload = JSON.parse(options.body);
  assert.equal(payload.model,"deepseek-v4.1-flash");
  assert.equal(payload.messages[1].content,manuscript);
  assert.equal(payload.response_format.type,"json_object");
  return Response.json(completion,{status:providerStatus});
};
assert.equal((await request("/api/draft","member","POST",{source:manuscript},{origin:"https://elsewhere.example"})).status,403);
const fullDraft = await request("/api/draft","member","POST",{source:manuscript});
assert.equal(fullDraft.status,200);
assert.deepEqual(fullDraft.body,{draft:sections});
assert.ok(!JSON.stringify(fullDraft.body).includes(draftKey));
completion.choices[0].finish_reason = "length";
assert.equal((await request("/api/draft","member","POST",{source:manuscript})).status,502);
completion = {choices:[{finish_reason:"stop",message:{content:'{"draft":[{}]}'}}]};
assert.equal((await request("/api/draft","member","POST",{source:manuscript})).status,502);
providerStatus = 401;
assert.equal((await request("/api/draft","member","POST",{source:manuscript})).status,502);
providerStatus = 429;
assert.equal((await request("/api/draft","member","POST",{source:manuscript})).status,429);
console.log("Verified DeepSeek authentication, full structured draft, no credential disclosure and generation failures.");

const textModelId = randomUUID();
const textModel = {
  kind:"draft",name:"出稿 Pro",model:"deepseek-v4-pro",
  endpoint:"https://token.aitoolbox.xin/v1/chat/completions",auth:"Bearer Token",key:draftKey
};
const storedDraft = await request("/api/models/" + textModelId,"member","PUT",textModel);
assert.equal(storedDraft.status,200,JSON.stringify(storedDraft.body));
assert.equal(storedDraft.body.kind,"draft");
assert.equal(storedDraft.body.hasKey,true);
assert.equal(storedDraft.body.key,undefined);
assert.equal((await request("/api/draft","colleague","POST",{source:manuscript,modelId:textModelId})).status,404);
assert.equal((await request("/api/draft","member","POST",{source:manuscript,modelId:model})).status,400);
env.DRAFT_FETCH = async (url,options) => {
  assert.equal(url,textModel.endpoint);
  assert.equal(new Headers(options.headers).get("authorization"),"Bearer " + draftKey);
  assert.equal(JSON.parse(options.body).model,"deepseek-v4-pro");
  return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify({draft:sections})}}]});
};
const selectedDraft = await request("/api/draft","member","POST",{source:manuscript,modelId:textModelId});
assert.equal(selectedDraft.status,200,JSON.stringify(selectedDraft.body));
assert.deepEqual(selectedDraft.body,{draft:sections});
const planning = {slides:sections,styles:["grid","garden"],modelId:textModelId};
const resultPlan = {style:"grid",reason:"分步推导",pages:[
  {layout:"text",cues:[{at:"先来",focus:"数量"}]},
  {layout:"steps",cues:[]}
]};
env.DRAFT_FETCH = async (url,options) => {
  assert.equal(url,textModel.endpoint);
  const body = JSON.parse(options.body);
  assert.equal(body.model,textModel.model);
  assert.deepEqual(JSON.parse(body.messages[1].content).slides,sections);
  return Response.json({choices:[{message:{content:JSON.stringify(resultPlan)}}]});
};
const planned = await request("/api/lesson/plan","member","POST",planning);
assert.deepEqual(planned.body,{...resultPlan,videoPrompt:""});
resultPlan.pages[0].cues[0].focus = "原稿无此内容";
assert.deepEqual((await request("/api/lesson/plan","member","POST",planning)).body.pages[0].cues,[]);
resultPlan.pages[0].diagram = {
  groups:[{id:"pencils",asset:"pencil",rows:1,columns:3,x:50,y:50}],
  actions:[{target:"pencils",at:"先来读题",effect:"move",x:30,y:50}]
};
assert.equal((await request("/api/lesson/plan","member","POST",planning)).body.pages[0].diagram.groups[0].columns,3);
resultPlan.pages[0].diagram.actions[0].at = "未出现的台词";
const repairedPlan = await request("/api/lesson/plan","member","POST",planning);
assert.equal(repairedPlan.status,200);
assert.equal(repairedPlan.body.pages[0].diagram.groups[0].columns,3);
assert.deepEqual(repairedPlan.body.pages[0].diagram.actions,[]);
assert.equal(repairedPlan.body.pages[1].layout,"steps");
resultPlan.pages.pop();
resultPlan.pages[0] = {...resultPlan.pages[0],page:2,layout:"formula",diagram:{groups:[]},cues:["未按格式"]};
const partialPlan = await request("/api/lesson/plan","member","POST",planning);
assert.equal(partialPlan.status,200);
assert.deepEqual(partialPlan.body.fallbackPages,[1]);
assert.deepEqual(partialPlan.body.pages,[{layout:"auto",cues:[]},{layout:"formula",cues:[]}]);
const finalScenes = {
  title:"最终标题",source:"初稿",style:"grid",modelId:textModelId,
  slides:[{...sections[0],centered:true,appearance:{palette:"warm"}},
    {...sections[1],plan:{layout:"formula",manualLayout:true,cues:[]}}]
};
const finalDiagram = {
  groups:[{id:"pencils",asset:"pencil",rows:1,columns:3,x:50,y:50}],
  actions:[{target:"pencils",at:"先来读题",effect:"move",x:30,y:50}]
};
let finalPages = [
  {title:"不能采用的标题",script:"不能采用的口播",layout:"auto",cues:[],diagram:finalDiagram},
  {layout:"auto",cues:[],diagram:{...finalDiagram,actions:[]}}
];
env.DRAFT_FETCH = async (url,options) => {
  const {messages,model} = JSON.parse(options.body);
  assert.equal(url,textModel.endpoint);
  assert.equal(model,textModel.model);
  const input = JSON.parse(messages[1].content);
  assert.equal(input.style,"grid");
  assert.equal(input.slides[0].title,sections[0].title);
  assert.equal(input.slides[0].appearance.palette,"warm");
  return Response.json({choices:[{message:{content:JSON.stringify({pages:finalPages})}}]});
};
const planExport = user => request("/api/lesson/plan-export",user,"POST",finalScenes);
assert.equal((await planExport(null)).status,401);
assert.equal((await planExport("colleague")).status,404);
const finalResult = await planExport("member");
assert.equal(finalResult.status,200,JSON.stringify(finalResult.body));
assert.equal(finalResult.body.slides[0].script,sections[0].script);
assert.equal(finalResult.body.slides[0].title,sections[0].title);
assert.equal(finalResult.body.slides[0].plan.diagram.groups[0].columns,3);
assert.equal(finalResult.body.slides[1].plan.layout,"formula");
assert.equal(finalResult.body.slides[1].plan.diagram,undefined);
const normalPlans = finalPages;
finalPages = [
  {...finalPages[0],page:1,layout:"compare",concept:"先展示并排的两组，再将左侧对象移入视线中心。",visualSuggestion:"比较两组"},
  {...finalPages[1],page:2,layout:"auto"}
];
const creativePlan = await request("/api/lesson/plan-export","member","POST",{...finalScenes,creative:true});
assert.equal(creativePlan.status,200);
assert.deepEqual(creativePlan.body.fallbackPages,[2]);
assert.match(creativePlan.body.slides[0].aiConcept,/并排/);
assert.equal(creativePlan.body.slides[0].aiVisual,"比较两组");
assert.equal(creativePlan.body.slides[0].script,sections[0].script);
assert.equal(creativePlan.body.slides[0].plan.diagram.actions[0].effect,"move");
assert.equal(creativePlan.body.slides[1].aiConcept,undefined);
finalPages = normalPlans;
finalPages = [null,{page:2,layout:"steps"}];
const partialFinal = await planExport("member");
assert.equal(partialFinal.status,200);
assert.deepEqual(partialFinal.body.fallbackPages,[1]);
assert.deepEqual(partialFinal.body.slides[0].plan,{layout:"auto",cues:[]});
assert.equal(partialFinal.body.slides[1].plan.layout,"formula");

let attempts = 0;
env.DRAFT_FETCH = async () => {
  if (++attempts===1) return Response.json({choices:[{message:{content:" "}}]});
  const content = JSON.stringify({pages:[{page:2,layout:"text"},{page:1,plan:{layout:"steps"}}]});
  return Response.json({choices:[{message:{content:"```json\n" + content + "\n```"}}]});
};
const secondAttempt = await planExport("member");
assert.equal(attempts,2);
assert.equal(secondAttempt.status,200);
assert.deepEqual(secondAttempt.body.slides.map(slide => slide.plan.layout),["steps","formula"]);
assert.equal(secondAttempt.body.fallbackPages,undefined);

attempts = 0;
env.DRAFT_FETCH = async () => {
  attempts++;
  return new Response(null);
};
const emptyPlan = await planExport("member");
assert.equal(attempts,2);
assert.equal(emptyPlan.status,200);
assert.deepEqual(emptyPlan.body.fallbackPages,[1,2]);
assert.deepEqual(emptyPlan.body.slides.map(slide => slide.plan.layout),["auto","formula"]);

const canceledPlan = new AbortController();
let canceledProviderSignal;
env.DRAFT_FETCH = async (_, {signal}) => {
  canceledProviderSignal = signal;
  canceledPlan.abort();
  signal.throwIfAborted();
};
const canceled = await request("/api/lesson/plan-export","member","POST",finalScenes,{signal:canceledPlan.signal});
assert.equal(canceled.status,499);
assert.equal(canceledProviderSignal?.aborted,true);

const originalTimeout = AbortSignal.timeout;
const modelDeadline = new AbortController();
let timedOutProviderSignal;
try {
  AbortSignal.timeout = milliseconds => milliseconds===30_000 ? modelDeadline.signal : originalTimeout(milliseconds);
  env.DRAFT_FETCH = async (_, {signal}) => {
    timedOutProviderSignal = signal;
    modelDeadline.abort();
    signal.throwIfAborted();
  };
  assert.equal((await planExport("member")).status,504);
  assert.equal(timedOutProviderSignal?.aborted,true);
} finally {
  AbortSignal.timeout = originalTimeout;
}

const correction = {...planning,style:"grid",feedback:"开场改成两秒，第二页插图放大并移到右侧。"};
let patch = {introSeconds:2,changes:[{page:2,appearance:{illustrationSize:"large",arrangement:"right"}}]};
env.DRAFT_FETCH = async (url,options) => {
  const {messages,model} = JSON.parse(options.body);
  assert.equal(url,textModel.endpoint);
  assert.equal(model,textModel.model);
  const input = JSON.parse(messages[1].content);
  assert.equal(input.feedback,correction.feedback);
  assert.equal(input.slides[1].script,sections[1].script);
  return Response.json({choices:[{message:{content:JSON.stringify(patch)}}]});
};
const revise = payload => request("/api/lesson/revise","member","POST",payload);
const corrected = await revise(correction);
assert.equal(corrected.status,200,JSON.stringify(corrected.body));
assert.equal(corrected.body.introSeconds,2);
assert.deepEqual(corrected.body.changed,[2]);
assert.deepEqual(corrected.body.slides[0],{...sections[0],centered:false});
assert.equal(corrected.body.slides[1].script,sections[1].script);
assert.deepEqual(corrected.body.slides[1].appearance,patch.changes[0].appearance);
assert.equal(corrected.body.slides[1].visual,sections[1].visual);
assert.equal((await revise({...correction,feedback:" "})).status,400);
patch = {changes:[{page:2,script:correction.feedback}]};
assert.equal((await revise(correction)).status,502);
patch = {changes:[{page:2,visual:correction.feedback}]};
assert.equal((await revise(correction)).status,502);
patch = {changes:[{page:4,centered:true}]};
assert.equal((await revise(correction)).status,502);
patch = {changes:[]};
assert.equal((await revise(correction)).status,422);
patch = {changes:[{page:2,script:"把算出的结果代回题目，看看是否正确。"}]};
const rewritten = await revise({...correction,scope:"text"});
assert.equal(rewritten.status,200);
assert.equal(rewritten.body.slides[1].script,patch.changes[0].script);
assert.equal(rewritten.body.slides[1].visual,sections[1].visual);
patch = {changes:[{page:2,script:correction.feedback}]};
assert.equal((await revise({...correction,scope:"text"})).status,502);
patch = {changes:[{page:2,appearance:{palette:"warm"}}]};
assert.equal((await revise({...correction,scope:"text"})).status,502);
patch = {changes:[{page:2,title:"代回验算",appearance:{palette:"warm"}}]};
const combined = await revise({...correction,scope:"both"});
assert.equal(combined.status,200);
assert.equal(combined.body.slides[1].title,"代回验算");
assert.equal(combined.body.slides[1].appearance.palette,"warm");
patch = {scope:"text",changes:[{page:2,title:"检查答案"}]};
assert.equal((await revise({...correction,scope:"auto"})).body.slides[1].title,"检查答案");
patch.changes[0].appearance = {palette:"warm"};
assert.equal((await revise({...correction,scope:"auto"})).status,502);
assert.equal((await revise({...correction,scope:"invalid"})).status,400);
console.log("Verified feedback routing, selective edits, opening duration and rejected responses.");
assert.equal((await request("/api/models/" + textModelId,"member","PUT",{...textModel,endpoint:"https://unapproved.example/completions"})).status,200);
assert.equal((await request("/api/draft","member","POST",{source:manuscript,modelId:textModelId})).status,400);
console.log("Verified user-configured draft models, model selection, cross-account isolation, type separation and authorized origins.");


const usage = await request("/api/lesson/model-usage","member");
assert.equal(usage.status,200);
assert.ok(usage.body.requests>0);
env.LESSON_DAILY_MODEL_LIMIT = usage.body.requests;
assert.equal((await request("/api/draft","member","POST",{source:manuscript})).status,429);
delete env.LESSON_DAILY_MODEL_LIMIT;
assert.equal((await request("/api/lesson/model-usage",null)).status,401);
const lesson = {
  title:"植树问题",source:"一条步道长144米，每隔12米植树，两端都种。",voice:"slow",
  slides:[{title:"算间隔",visual:"144 ÷ 12 = 12",script:"一百四十四除以十二。",centered:true}]
};
assert.equal((await request("/api/video/jobs","member","POST",{})).status,404);
assert.equal((await request("/api/render/lesson",null,"POST",lesson)).status,401);
assert.equal((await request("/api/render/lesson","member","POST",lesson)).status,503);
assert.equal((await request("/api/render/lesson","member","POST",{...lesson,slides:[]})).status,400);
assert.equal((await request("/api/render/lesson","member","POST",lesson,{origin:"https://elsewhere.example"})).status,403);
const defaultVoice = "zh-CN-XiaoxiaoNeural";
assert.equal((await request("/api/lesson/voice","member")).body.voice,defaultVoice);
assert.equal((await request("/api/admin/voice","member","POST",{voice:defaultVoice})).status,403);
assert.equal((await request("/api/admin/voice","admin","POST",{voice:"invalid"})).status,400);
assert.equal((await request("/api/admin/voice","admin","POST",{voice:"zh-CN-YunxiNeural"})).status,200);
assert.equal((await request("/api/lesson/voice","member")).body.voice,"zh-CN-YunxiNeural");
env.LESSON_RENDER = async payload => {
  assert.equal(payload.voice,"zh-CN-YunxiNeural");
  assert.equal(payload.audioOnly,true);
  return {status:200,file:Buffer.from("wav")};
};
assert.equal((await request("/api/render/lesson","member","POST",{...lesson,audioOnly:true})).headers.get("content-type"),"audio/wav");
env.LESSON_RENDER = async () => ({status:502});
assert.equal((await request("/api/render/lesson","member","POST",lesson)).status,502);
assert.equal((await request("/api/admin/voice","admin","POST",{voice:defaultVoice})).status,200);
const fakeMp4 = "lesson-mp4-test";
env.LESSON_RENDER = async payload => {
  assert.deepEqual(payload,{...lesson,voice:defaultVoice});
  return {status:200,file:Buffer.from(fakeMp4)};
};
const renderedLesson = await request("/api/render/lesson","member","POST",lesson);
assert.equal(renderedLesson.status,200);
assert.equal(renderedLesson.headers.get("content-type"),"video/mp4");
assert.equal(renderedLesson.body,fakeMp4);
const archived = await request("/api/render/lesson","member","POST",{
  ...lesson,archive:{projectId:id,templateId:"grid",draft:lesson.slides}
});
assert.equal(archived.status,200,JSON.stringify(archived.body));
const archivePath = "/api/projects/" + id + "/versions";
assert.equal((await request(archivePath,"member")).body[0].id,archived.body.id);
assert.equal((await request(archivePath,"colleague")).status,404);
assert.equal((await request(archivePath+"/"+archived.body.id,"member")).body.templateId,"grid");
assert.equal((await fetchMedia(archived.body.url,"member","bytes=0-3")).status,206);
assert.equal((await fetchMedia(archived.body.url,"colleague")).status,404);
assert.equal((await fetchMedia("/api/media/lesson/"+archived.body.id+".mp4","colleague")).status,404);
let reviewCalls = 0;
env.DRAFT_FETCH = async (_url,{body}) => {
  reviewCalls++;
  const input = JSON.parse(JSON.parse(body).messages[1].content);
  assert.equal(input.slides[0].script,lesson.slides[0].script);
  return Response.json({choices:[{message:{content:JSON.stringify({findings:[{page:1,message:"请检查间隔标注。"}]})}}]});
};
const reviewPath = archivePath+"/"+archived.body.id+"/review";
assert.equal((await request(reviewPath,"colleague","POST",{})).status,404);
const checkedVersion = await request(reviewPath,"member","POST",{});
assert.equal(checkedVersion.status,200,JSON.stringify(checkedVersion.body));
assert.equal(checkedVersion.body.modelReview.findings[0].page,1);
assert.equal((await request(reviewPath,"member","POST",{})).status,200);
assert.equal(reviewCalls,1);
assert.ok((await request(archivePath,"member")).body[0].quality.modelReview);
const queuePath = "/api/production/batch";
const queueItem = queuePath+"/"+id;
assert.equal((await request(queueItem,"colleague","PUT",{status:"queued"})).status,404);
assert.equal((await request(queueItem,"member","PUT",{status:"queued"})).status,200);
assert.equal((await request(queuePath,"member")).body[0].status,"queued");
assert.deepEqual((await request(queuePath,"colleague")).body,[]);
const batchRender = {...lesson,archive:{projectId:id,templateId:"grid",draft:lesson.slides,batch:true}};
const batchVideo = await request("/api/render/lesson","member","POST",batchRender);
assert.equal(batchVideo.status,200);
assert.equal((await request("/api/render/lesson","member","POST",batchRender)).body.id,batchVideo.body.id);
assert.equal((await request(queueItem,"member","PUT",{status:"done",videoId:batchVideo.body.id})).status,200);
await request(queueItem,"member","PUT",{status:"failed",error:"迟到的失败回包"});
assert.equal((await request(queuePath,"member")).body[0].status,"done");
assert.equal((await request("/api/render/lesson","member","POST",{
  ...batchRender,archive:{...batchRender.archive,requireCreative:true}
})).status,400);
env.LESSON_RENDER = async () => ({status:200,file:Buffer.from(fakeMp4)});
const updatedBatchRender = await request("/api/render/lesson","member","POST",{
  ...batchRender,slides:lesson.slides.map(page=>({...page,visual:"修改过的画面文字",aiConcept:"让关键文字在口播前可见"})),
  archive:{...batchRender.archive,requireCreative:true}
});
assert.equal(updatedBatchRender.status,200);
assert.notEqual(updatedBatchRender.body.id,batchVideo.body.id);
const changedJob = randomUUID();
assert.equal((await request(queueItem,"member","PUT",{status:"running",jobId:changedJob,restart:true})).status,200);
await request(queueItem,"member","PUT",{status:"failed",jobId:randomUUID(),error:"迟到的失败回包"});
assert.equal((await request(queuePath,"member")).body[0].jobId,changedJob);
assert.equal((await request(queueItem,"member","PUT",{status:"done",jobId:changedJob,videoId:updatedBatchRender.body.id})).status,200);
assert.equal((await request(queuePath,"member")).body[0].videoId,updatedBatchRender.body.id);
assert.deepEqual((await request(queuePath,"colleague","DELETE",{ids:[id]})).body.removed,[]);
assert.equal((await request(queuePath,"member","DELETE",{ids:[]})).status,400);
assert.equal((await request(queuePath,"member","DELETE",{ids:[id,"invalid"]})).status,400);
assert.equal((await request(queueItem,"member","PUT",{status:"running",jobId:changedJob,restart:true})).status,200);
assert.deepEqual((await request(queuePath,"member","DELETE",{ids:[id]})).body.removed,[]);
await request(queueItem,"member","PUT",{status:"failed",jobId:changedJob,error:"测试"});
assert.deepEqual((await request(queuePath,"member","DELETE",{ids:[id,id,randomUUID()]})).body.removed,[id]);
assert.deepEqual((await request(queuePath,"member")).body,[]);
assert.equal((await request("/api/projects/"+id,"member")).status,404);
assert.ok(!(await request("/api/projects","member")).body.some(item=>item.id===id));
assert.equal((await request(archivePath,"member")).status,404);
assert.equal((await fetchMedia(archived.body.url,"member")).status,404);
assert.equal((await request(queueItem,"member","PUT",{status:"queued"})).status,404);
const deletedPath = "/api/admin/projects/"+id;
assert.equal((await request(deletedPath,"member")).status,403);
const deletedRecord = (await request(deletedPath,"admin")).body;
assert.ok(deletedRecord.deleted_at);
assert.ok(deletedRecord.versions.some(version=>version.id===updatedBatchRender.body.id));
assert.ok((await request("/api/admin/users/"+memberId,"admin")).body.projects.some(item=>item.id===id && item.deleted_at));
const deletedVideoPath = deletedPath+"/versions/"+updatedBatchRender.body.id+"/video";
assert.equal((await fetchMedia(deletedVideoPath,"member")).status,403);
assert.equal((await fetchMedia(deletedVideoPath,"admin","bytes=0-3")).status,206);
env.BACKGROUND_QUEUE=true;
const queuedId=randomUUID();
const queueContent={...lesson,templateId:"grid",draft:lesson.slides,slides:lesson.slides};
const reviewFetch=env.DRAFT_FETCH;
let queuePlans=0;
env.DRAFT_FETCH=async(url,options)=>{
  const input=JSON.parse(JSON.parse(options.body).messages[1].content);
  if (input.quality) return reviewFetch(url,options);
  queuePlans++;
  return Response.json({choices:[{message:{content:JSON.stringify({pages:[{page:1,layout:"formula",concept:"按旁白逐步展示算式和结果",cues:[]}]})}}]});
};
await request("/api/projects/"+queuedId,"member","PUT",{title:"后台验收",revision:0,content:queueContent});
await request(queuePath+"/"+queuedId,"member","PUT",{status:"queued"});
const command=(action,account="member")=>request(queuePath,account,"POST",{ids:[queuedId],action});
assert.equal((await command("render","colleague")).body.count,0);
assert.equal((await command("render")).body.count,1);
assert.equal((await command("render")).body.count,0);
await command("pause");
assert.equal((await command("withdraw")).body.withdrawn,1);
assert.equal((await command("render")).body.count,1);
await command("pause");
assert.equal(await runNextLesson(env),false);
await command("resume");
env.LESSON_RENDER=async()=>({status:502});
await runNextLesson(env);
let queuedRow=(await request(queuePath,"member")).body[0];
assert.equal(queuedRow.queue,"retry",JSON.stringify(queuedRow));
db.prepare("UPDATE lesson_batch_items SET queue='active',due=0 WHERE project_id=?").run(queuedId);
env.LESSON_RENDER=async()=>({status:200,file:Buffer.from(fakeMp4),quality:{checked:true,warnings:[]}});
await Promise.all([runNextLesson(env),runNextLesson(env)]);
queuedRow=(await request(queuePath,"member")).body[0];
assert.equal(queuedRow.status,"done",JSON.stringify(queuedRow));
assert.ok(queuedRow.report.modelReview);
assert.equal(queuePlans,1);
assert.equal((await request(queuePath,"member","POST",{ids:[queuedId],action:"recheck"})).body.checked,true);
assert.equal((await request(queuePath,"colleague","POST",{ids:[queuedId],action:"recheck"})).status,409);
const layer={field:"var:地点",x:60,y:60,w:600,h:120,start:0,end:100,color:"#173465",font:"bold",size:34,align:"left",enter:"rise",exit:"none"};
const artwork={...layer,field:"artwork",asset:crypto.randomUUID(),text:"插图.jpg",fit:"cover",x:0,y:0,w:960,h:540};
const canvas={pages:{body:[layer,artwork]}};
const layoutTemplate={name:"固定布局",bg:"#ffffff",accent:"#5678ff",ink:"#123456",production:{variables:["地点"],canvas}};
const fixed=await request("/api/templates/personal","member","POST",layoutTemplate);
assert.equal(fixed.status,200);
assert.deepEqual(JSON.parse(fixed.body.production).canvas.pages.body[1],artwork);
for(const invalid of [{asset:""},{fit:"invalid"},{y:1}]){
  const production={canvas:{pages:{body:[{...artwork,...invalid}]}}};
  assert.equal((await request("/api/templates/personal","member","POST",{...layoutTemplate,production})).status,400);
}
assert.equal(JSON.parse(fixed.body.production).canvas.pages.body[0].field,"var:地点");
assert.equal((await request("/api/templates/personal","member","POST",{...layoutTemplate,production:{variables:[],canvas}})).status,400);
assert.equal((await request("/api/render/lesson","member","POST",{...lesson,canvas:{pages:{body:[{...layer,x:900}]}}})).status,400);
assert.equal((await request("/api/projects/"+queuedId+"/versions","member")).body.length,1);
console.log("Verified persistent queue, owner isolation, pause, retry, expired lease, quality report and deduplication.");
const previewRequest = {...lesson,style:"garden",preview:0};
env.LESSON_RENDER = async payload => {
  assert.deepEqual(payload,{...previewRequest,voice:defaultVoice});
  return {status:200,file:Buffer.from("preview")};
};
assert.equal((await request("/api/render/lesson","member","POST",previewRequest)).headers.get("content-type"),"image/png");
assert.equal((await request("/api/render/lesson","member","POST",{...previewRequest,preview:1})).status,400);
const visualEdit = {...lesson,slides:[{...lesson.slides[0],appearance:{arrangement:"right",palette:"warm"}}]};
env.LESSON_RENDER = async payload => {
  assert.deepEqual(payload.slides[0].appearance,visualEdit.slides[0].appearance);
  assert.equal(payload.slides[0].script,lesson.slides[0].script);
  return {status:200,file:Buffer.from(fakeMp4)};
};
assert.equal((await request("/api/render/lesson","member","POST",visualEdit)).status,200);
env.LESSON_RENDER = async () => ({status:429});
assert.equal((await request("/api/render/lesson","member","POST",lesson)).status,429);
console.log("Verified authenticated code rendering, full reviewed lesson payload, MP4 response, and retired provider route.");

const guestPassword = "synthetic-guest-password";
assert.doesNotMatch((await request("/login")).body,/name="username"[^>]*value="user"/);
env.LESSON_PUBLIC_LOGIN_PASSWORD = guestPassword;
await ensurePublicMember(env);
const guestPage = await request("/login");
assert.match(guestPage.body,/账号 <strong>user<\/strong> · 密码 <strong>synthetic-guest-password<\/strong>/);
assert.match(guestPage.body,/name="username"[^>]*value="user"/);
assert.match(guestPage.body,/name="password"[^>]*value="synthetic-guest-password"/);
const guestLogin = await request("/api/auth/login",null,"POST",{username:"user",password:guestPassword});
assert.deepEqual(guestLogin.body,{destination:"/"});
useSession(guestLogin,"public-member");
await ensurePublicMember(env);
assert.equal((await request("/api/me","public-member")).body.admin,false);
assert.equal((await request("/","public-member")).status,200);
assert.equal((await request("/admin","public-member")).status,403);
assert.equal((await request("/api/admin/users","public-member")).status,403);
assert.equal((await request("/js/admin.js","public-member")).status,403);
const visitor = guestLogin.headers.getSetCookie().find(value => value.startsWith("__Secure-ai_videos_visitor="));
assert.ok(visitor?.includes("HttpOnly"));
const otherGuest = await request("/api/auth/login",null,"POST",{username:"user",password:guestPassword});
useSession(otherGuest,"second-visitor");
const firstVisitorProject = randomUUID();
assert.equal((await request("/api/projects/"+firstVisitorProject,"public-member","PUT",{title:"访客项目",revision:0,content:{source:"稿件"}})).status,200);
assert.ok((await request("/api/projects","second-visitor")).body.some(item=>item.id===firstVisitorProject));
const sharedPath="/api/projects/"+firstVisitorProject;
assert.equal((await request(sharedPath,"second-visitor")).status,200);
const editShared={title:"共同编辑",revision:1,content:{source:"第二台设备"}};
assert.equal((await request(sharedPath,"second-visitor","PUT",editShared)).body.revision,2);
assert.equal((await request(sharedPath,"public-member","PUT",editShared)).status,409);
assert.equal((await request(sharedPath,"member")).status,404);
assert.equal((await request(queuePath+"/"+firstVisitorProject,"public-member","PUT",{status:"queued"})).status,200);
assert.equal((await request(queuePath,"second-visitor")).body[0].id,firstVisitorProject);
const sharedTemplate=await request("/api/templates/personal","public-member","POST",layoutTemplate);
assert.ok((await request("/api/templates","second-visitor")).body.some(item=>item.id===sharedTemplate.body.id));
const updateSharedTemplate={...layoutTemplate,version:sharedTemplate.body.version};
const sharedTemplatePath="/api/templates/personal/"+sharedTemplate.body.id;
assert.equal((await request(sharedTemplatePath,"second-visitor","POST",updateSharedTemplate)).status,200);
assert.equal((await request(sharedTemplatePath,"public-member","POST",updateSharedTemplate)).status,409);
const oldVisitorId=(await request("/api/me","public-member")).body.id;
db.prepare("UPDATE projects SET owner_id=? WHERE id=?").run(oldVisitorId,firstVisitorProject);
db.prepare("UPDATE lesson_batch_items SET owner_id=? WHERE project_id=?").run(oldVisitorId,firstVisitorProject);
db.prepare("UPDATE personal_templates SET owner_id=? WHERE id=?").run(oldVisitorId,sharedTemplate.body.id);
await ensurePublicMember(env);
await ensurePublicMember(env);
assert.equal((await request(queuePath,"second-visitor")).body[0].id,firstVisitorProject);
assert.ok((await request("/api/templates","second-visitor")).body.some(item=>item.id===sharedTemplate.body.id));
const returningVisitor = await request("/api/auth/login",null,"POST",{username:"user",password:guestPassword},{cookie:visitor.split(";")[0]});
useSession(returningVisitor,"returning-visitor");
assert.equal((await request("/api/projects/"+firstVisitorProject,"returning-visitor")).body.title,"共同编辑");
assert.deepEqual((await request(queuePath,"second-visitor","DELETE",{ids:[firstVisitorProject]})).body.removed,[firstVisitorProject]);
assert.equal((await request(sharedPath,"public-member")).status,404);
assert.equal((await request("/api/admin/projects/"+firstVisitorProject,"second-visitor")).status,403);
assert.ok((await request("/api/admin/projects/"+firstVisitorProject,"admin")).body.deleted_at);

env.LESSON_PUBLIC_DAILY_LIMIT = "1";
env.LESSON_PUBLIC_CONCURRENCY = "1";
let allowResponse;
let providerStarted;
const started = new Promise(resolve => {providerStarted = resolve;});
env.DRAFT_FETCH = () => new Promise(resolve => {allowResponse = resolve;providerStarted();});
const pendingGuestDraft = request("/api/draft","public-member","POST",{source:manuscript});
await started;
const busyGuest = await request("/api/draft","second-visitor","POST",{source:manuscript});
assert.match(busyGuest.body.error,/正在处理其他请求/);
allowResponse(Response.json({choices:[{message:{content:JSON.stringify({draft:sections})}}]}));
assert.equal((await pendingGuestDraft).status,200);
const limitedGuest = await request("/api/draft","second-visitor","POST",{source:manuscript});
assert.match(limitedGuest.body.error,/次数已达/);
const publicUse = (await request("/api/lesson/model-usage","second-visitor")).body;
assert.equal(publicUse.shared,true);
assert.equal(publicUse.requests,1);
assert.equal(publicUse.limit,1);
console.log("Verified prefilled public login, shared user workspace, migration, conflict handling, deleted record isolation, shared quotas, concurrency, and denied admin access.");

const globalPromptPath = "/api/admin/video-prompt";
const readPromptPath = "/api/lesson/video-prompt";
const globalPreference = "算式分步出现";
const projectPreference = "用左右对照布局";
assert.deepEqual((await request(readPromptPath,"member")).body,{videoPrompt:""});
assert.equal((await request(globalPromptPath,"member","PUT",{videoPrompt:globalPreference})).status,403);
assert.equal((await request(globalPromptPath,"admin","PUT",{videoPrompt:globalPreference},{origin:"https://elsewhere.example"})).status,403);
assert.equal((await request(globalPromptPath,"admin","PUT",{videoPrompt:"长".repeat(2001)})).status,400);
assert.deepEqual((await request(globalPromptPath,"admin","PUT",{videoPrompt:globalPreference})).body,{videoPrompt:globalPreference});
assert.deepEqual((await request(readPromptPath,"member")).body,{videoPrompt:globalPreference});
let lastPreference;
env.DRAFT_FETCH = async (_,options) => {
  const {messages} = JSON.parse(options.body);
  lastPreference = JSON.parse(messages[1].content).videoPrompt;
  return Response.json({choices:[{message:{content:JSON.stringify({style:"grid",pages:[{layout:"text",cues:[]},{layout:"steps",cues:[]}]})}}]});
};
assert.equal((await request("/api/lesson/plan","member","POST",{...planning,modelId:null})).body.videoPrompt,globalPreference);
assert.equal(lastPreference,globalPreference);
assert.equal((await request("/api/lesson/plan-export","member","POST",{...finalScenes,modelId:null,videoPrompt:" " + projectPreference + " "})).body.videoPrompt,projectPreference);
assert.equal(lastPreference,projectPreference);
assert.equal((await request("/api/lesson/plan-export","member","POST",{...finalScenes,videoPrompt:42})).status,400);
assert.deepEqual((await request(globalPromptPath,"admin","PUT",{videoPrompt:""})).body,{videoPrompt:""});
console.log("Verified global prompt permissions, project overrides, and forwarding to both scene planning routes.");

// Use a stub provider. No user template or credential is sent to an external service.
const templateApi="/api/production/template";
env.LESSON_PRODUCTION=async (op,data)=>{
  assert.equal(op,"read-template");
  return new TextEncoder().encode(JSON.stringify(JSON.parse(new TextDecoder().decode(data))));
};
let analysisInput;
env.DRAFT_FETCH=async (url,options)=>{
  analysisInput=JSON.parse(options.body).messages[1].content;
  const content=JSON.stringify({pages:[{name:"封面",bg:"#f9fcff",layers:[{field:"title",x:40,y:72,w:560,h:75,size:34}]}]});
  return Response.json({choices:[{message:{content}}]});
};
const visualImport=await request(templateApi,"member","POST",{images:["YWJj"]});
assert.equal(visualImport.status,200,JSON.stringify(visualImport.body));
assert.equal(analysisInput[1].image_url.url,"data:image/jpeg;base64,YWJj");
assert.equal(visualImport.body.canvas.pages.body[0].field,"title");
assert.equal(visualImport.body.analyzed,true);
assert.equal((await request(templateApi,"member","POST",{text:"文档结构"})).status,200);
assert.equal(analysisInput,"文档结构");
env.DRAFT_FETCH=async()=>Response.json({choices:[{message:{content:"invalid"}}]});
assert.equal((await request(templateApi,"member","POST",{text:"异常返回"})).status,422);
const nativeResult=await request(templateApi,"member","POST",{pages:[{layers:[{field:"visual",text:"说明"}]}],assets:[]});
assert.equal(nativeResult.body.analyzed,false);
assert.equal(nativeResult.body.canvas.pages.body[0].text,"说明");
console.log("Verified visual, text and presentation import, field mapping and provider fallback.");
