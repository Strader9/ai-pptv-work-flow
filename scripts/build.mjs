import {mkdir, readFile, writeFile, cp, rm} from "node:fs/promises";

const assets = {};
const clientPaths = `globalThis.lessonURL ??= ((base) => (value) =>
  typeof value === "string" && /^\\/(?!\\/)/.test(value) ? base + value : value
)(new URL("../", document.currentScript.src).pathname.slice(0,-1));\n`;
for (const [path,type,file] of [
  ["/","text/html","index.html"],
  ["/css/style.css","text/css","css/style.css"],
  ["/js/app.js","text/javascript","js/app.js"],
  ["/js/layout.js","text/javascript","js/layout.js"],
  ["/js/production.js","text/javascript","js/production.js"],
  ["/admin","text/html","admin.html"],
  ["/admin/templates","text/html","admin-templates.html"],
  ["/admin/users/new","text/html","admin-new-user.html"],
  ["/admin/invite","text/html","admin-invite.html"],
  ["/admin/login","text/html","admin-login.html"],
  ["/js/auth.js","text/javascript","js/auth.js"],
  ["/js/admin.js","text/javascript","js/admin.js"],
  ["/js/admin-api.js","text/javascript","js/admin-api.js"],
  ["/js/admin-templates.js","text/javascript","js/admin-templates.js"],
  ["/js/admin-new-user.js","text/javascript","js/admin-new-user.js"],
  ["/js/admin-invite.js","text/javascript","js/admin-invite.js"]
]) {
  const body = await readFile(new URL("../web/" + file,import.meta.url),"utf8");
  assets[path] = {type,body:type === "text/javascript" ? `"use strict";\n${clientPaths}${body}` : body};
}
// Use frames drawn by the same renderer as the MP4 export.
for (const id of ["garden","grid","editorial","board","classic","bare"]) {
  const jpg = await readFile(new URL("../web/previews/" + id + ".jpg",import.meta.url));
  assets["/css/style.css"].body += `
.sample.scene-${id}{background-image:url(data:image/jpeg;base64,${jpg.toString("base64")})}.sample.scene-${id}>*{visibility:hidden}`;
}
const output = new URL("../dist/",import.meta.url);
await Promise.all(["index.html","app.js","style.css"].map(file => rm(new URL(file,output),{force:true})));
await Promise.all([
  mkdir(new URL("server/",output),{recursive:true}),
  mkdir(new URL(".openai/",output),{recursive:true})
]);
const worker = await readFile(new URL("../worker/index.mjs",import.meta.url),"utf8");
const auth = await readFile(new URL("../worker/auth.mjs",import.meta.url),"utf8");
const model = await readFile(new URL("../worker/model.mjs",import.meta.url),"utf8");
const draft = await readFile(new URL("../worker/draft.mjs",import.meta.url),"utf8");
const lesson = await readFile(new URL("../worker/lesson.mjs",import.meta.url),"utf8");
const queue = await readFile(new URL("../worker/queue.mjs",import.meta.url),"utf8");
const production = await readFile(new URL("../worker/production.mjs",import.meta.url),"utf8");
await Promise.all([
  writeFile(new URL("server/index.js",output),"const assets = " + JSON.stringify(assets) + ";\n" + [auth,model,draft,lesson,production,queue,worker].join("\n")),
  cp(new URL("../.openai/hosting.json",import.meta.url),new URL(".openai/hosting.json",output)),
  cp(new URL("../drizzle/",import.meta.url),new URL(".openai/drizzle/",output),{recursive:true})
]);
