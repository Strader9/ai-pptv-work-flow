"use strict";

const $ = id => document.getElementById(id);
let users = [];
let templateNames = new Map();
let selected = null;
let loadVersion = 0;
let recordVersion = 0;
let hideTimer;
let sessionEnded = false;

function make(tag,text,classes) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (classes) element.className = classes;
  return element;
}
async function request(path,method = "GET",payload = {}) {
  const response = await fetch(lessonURL(path),{
    method,cache:"no-store",headers:method === "POST" ? {"Content-Type":"application/json"} : {},
    body:method === "POST" ? JSON.stringify(payload) : undefined
  });
  const data = await response.json().catch(() => null);
  if (response.status === 401 || response.status === 403 || (response.redirected && !data)) {
    sessionEnded = true;
    leaveRecord();
    $("record-content").replaceChildren();
    users = [];
    selected = null;
    $("users").replaceChildren();
    $("details").replaceChildren();
    $("admin-grid").hidden = true;
    $("admin-status").textContent = "";
    $("admin-auth-message").textContent = response.status === 403 ? "当前账号没有管理权限，请切换账号。" : "登录已经失效，请重新登录。";
    $("admin-auth-alert").hidden = false;
    throw new Error("请重新确认登录账号。");
  }
  if (!response.ok || !data) throw new Error(data?.error || "读取数据失败，请重试。");
  return data;
}
function listUsers() {
  const filter = $("filter").value.trim().toLowerCase();
  const matching = users.filter(user => [user.name,user.email].some(value => value.toLowerCase().includes(filter)));
  $("users").replaceChildren(...(matching.length ? matching.map(user => {
    const button = make("button",undefined,"user-item");
    button.setAttribute("aria-pressed",String(selected?.id === user.id));
    button.append(make("strong",user.name),make("span",user.email,"hint"),make("span",user.projects + " 个项目 · " + user.models + " 个接口","hint"));
    if (user.blocked) button.append(make("span","已停用","badge"));
    else if (user.lockedUntil > Date.now()) button.append(make("span","登录锁定中","badge warn"));
    button.onclick = () => loadUser(user);
    return button;
  }) : [make("p",filter ? "没有匹配的用户。" : "还没有已登录的用户。","hint")]));
}
function entry(label,action) {
  const button = make("button",label);
  button.onclick = action;
  return button;
}
function section(title,entries,placeholder) {
  const group = make("section",undefined,"ruled admin-section");
  group.append(make("h2",title));
  if (!entries.length) group.append(make("p",placeholder,"hint"));
  for (const item of entries) group.append(item);
  return group;
}
function info(parent,label,value) {
  if (value === undefined || value === null || value === "") return;
  const group = make("div",undefined,"record-field");
  group.append(make("strong",label),make("div",value,"record-text"));
  parent.append(group);
}
async function updateAccess(user,kind,payload) {
  $("admin-status").textContent = "正在提交…";
  try {
    await request("/api/admin/users/" + encodeURIComponent(user.id) + "/" + kind,"POST",payload);
    await refresh();
    $("admin-status").textContent = kind === "unlock" ? "已解除 " + user.name + " 的登录锁定，可以立即重新登录。"
      : payload.blocked ? user.name + " 的账号已停用，现有会话已失效。" : user.name + " 的账号已恢复，可以正常登录。";
  } catch (error) {
    if (!sessionEnded) $("admin-status").textContent = error.message;
  }
}
function accessPanel(user,state) {
  const locked = state.lockedUntil > Date.now();
  const group = make("section",undefined,"ruled admin-section");
  group.append(make("h2","账号状态"),make("p",
    state.blocked ? "已停用：无法登录，现有会话已失效。"
      : locked ? "登录锁定中：连续输错密码触发，约 " + Math.max(1,Math.ceil((state.lockedUntil - Date.now()) / 60000)) + " 分钟后自动解除。"
      : state.attempts ? "正常，可以登录。当前有待清理的失败记录：" + state.attempts + " 次。"
      : "正常，可以登录。","hint"));
  const actions = make("div",undefined,"actions");
  if (locked) actions.append(entry("解除登录锁定",() => updateAccess(user,"unlock",{})));
  actions.append(entry(state.blocked ? "恢复账号" : "停用账号",() => updateAccess(user,"access",{blocked:!state.blocked})));
  group.append(actions);
  return group;
}
function inlineConfirm(label,message,action,trigger) {
  const wrap = make("span",undefined,"inline-confirm");
  wrap.append(make("span",message,"hint"));
  const yes = make("button",label,"danger");
  const no = make("button","取消");
  yes.onclick = () => action(yes);
  no.onclick = () => { wrap.replaceWith(trigger); };
  wrap.append(yes,no);
  trigger.replaceWith(wrap);
}
function maintenancePanel(user) {
  const group = make("section",undefined,"ruled admin-section");
  group.append(make("h2","账号维护"),make("p","删除账号会同时移除该用户的项目、接口配置和已保存的密钥，无法恢复。","hint"));
  const actions = make("div",undefined,"actions");
  const remove = entry("删除账号",() => {
    inlineConfirm("确认删除","确认删除 " + user.name + " 及全部数据？",async confirmButton => {
      confirmButton.disabled = true;
      try {
        await request("/api/admin/users/" + encodeURIComponent(user.id) + "/delete","POST",{});
        selected = null;
        await refresh();
        $("admin-status").textContent = user.name + " 的账号与数据已删除。";
      } catch (error) {
        if (!sessionEnded) $("admin-status").textContent = error.message;
        confirmButton.disabled = false;
      }
    },remove);
  });
  remove.className = "danger";
  actions.append(remove);
  group.append(actions);
  return group;
}
async function loadTemplateNames() {
  try {
    const items = await request("/api/templates");
    templateNames = new Map(items.map(item => [item.id,item.name]));
  } catch {
    templateNames = new Map();
  }
}
async function loadUser(user) {
  const version = ++loadVersion;
  selected = user;
  listUsers();
  $("admin-status").textContent = "";
  $("details").replaceChildren(make("p","正在读取用户数据…","hint"));
  try {
    const data = await request("/api/admin/users/" + encodeURIComponent(user.id));
    if (version !== loadVersion || sessionEnded) return;
    const deleted = data.projects.filter(item=>item.deleted_at).map(item=>entry(item.title+" · "+item.deleted_at+" UTC",()=>showProject(item.id)));
    const projects = data.projects.filter(item=>!item.deleted_at).map(item => entry(item.title + " · " + item.updated_at,() => showProject(item.id)));
    const models = data.models.map(model => entry(model.name + (model.hasKey ? " · 已保存 Key" : " · 无 Key"),() => showModel(model)));
    const audit = data.access.map(item => make("p",item.accessed_at + " UTC · " + item.admin + " · " + (data.models.find(model => model.id === item.model_id)?.name || item.model_id),"hint"));
    $("details").replaceChildren(make("h2",user.name),make("p",user.email,"muted"),accessPanel(user,data),
      section("项目",projects,"该用户还没有保存项目。"),section("已删除的批量任务",deleted,"暂无已删除记录。"),section("模型接口配置",models,"该用户还没有保存接口配置。"),
      section("API Key 查看记录",audit,"该用户的密钥暂无查看记录。"),maintenancePanel(user));
  } catch (error) {
    if (version === loadVersion && !sessionEnded) $("details").replaceChildren(make("p",error.message,"notice"));
  }
}
function openRecord(title) {
  clearTimeout(hideTimer);
  recordVersion++;
  $("record-title").textContent = title;
  $("record-content").replaceChildren();
  recordScroll = window.scrollY;
  $("admin-grid").hidden = true;
  $("record").hidden = false;
  $("close-record").focus();
  window.scrollTo(0,0);
  return {version:recordVersion,body:$("record-content")};
}
async function showProject(id) {
  const {version,body} = openRecord("项目详情");
  body.append(make("p","正在读取项目…","hint"));
  try {
    const project = await request("/api/admin/projects/" + id);
    if (version !== recordVersion) return;
    body.replaceChildren();
    $("record-title").textContent = project.title;
    if (project.deleted_at) {
      info(body,"删除时间",project.deleted_at+" UTC");
      if (project.batch?.error) info(body,"删除前的错误",project.batch.error);
      for (const version of project.versions) {
        const video = make("video");
        video.controls = true;
        video.preload = "none";
        video.src = lessonURL("/api/admin/projects/"+id+"/versions/"+version.id+"/video");
        body.append(make("p","成片 · "+version.created_at+" UTC","hint"),video);
      }
    }
    const data = project.content;
    info(body,"原始稿件",data.source);
    const templateName = data.templateId === "bare" || data.template === -1 ? "不使用模板"
      : data.templateId ? templateNames.get(data.templateId) || "模板已移除"
      : data.template != null ? "旧项目需重新选择模板" : "";
    info(body,"模板",templateName);
    info(body,"试听音色",data.voice === "slow" ? "舒缓讲解" : "清晰讲解");
    for (const [label,items] of [["逐段讲解稿",data.draft],["逐页画面",data.slides]]) {
      if (!Array.isArray(items) || !items.length) continue;
      const group = make("details",undefined,"ruled");
      group.append(make("summary",label + " · " + items.length));
      items.forEach((item,index) => {
        info(group,"第 " + (index + 1) + " 项",item.title);
        info(group,"画面文字",item.visual);
        info(group,"口播稿",item.script);
        if (item.centered !== undefined) info(group,"排版",item.centered ? "居中" : "左对齐");
      });
      body.append(group);
    }
    const raw = make("details",undefined,"ruled");
    raw.append(make("summary","完整项目字段"),make("pre",JSON.stringify(data,null,2),"record-text"));
    body.append(raw);
  } catch (error) {
    if (version === recordVersion) body.replaceChildren(make("p",error.message,"notice"));
  }
}
function showModel(model) {
  const {version,body} = openRecord(model.name);
  info(body,"用途",model.kind === "draft" ? "AI 模型" : "视频模型");
  for (const [label,key] of [
    ["模型 ID / 版本","model"],["提交地址","endpoint"],["鉴权方式","auth"],["鉴权请求头","authHeader"],
    ["返回方式","mode"],["任务查询地址","status"],["任务 ID 字段","task"],["请求体映射","body"],["视频地址字段","output"]
  ]) info(body,label,model[key]);
  const keyOutput = make("pre",model.hasKey ? "••••••••" : "未保存","record-text");
  body.append(make("strong","API Key"),keyOutput);
  if (!model.hasKey) return;
  const button = entry("显示完整 API Key",async () => {
    if (button.dataset.revealed === "true") {
      hide();
      return;
    }
    button.disabled = true;
    message.textContent = "";
    try {
      const result = await request("/api/admin/models/" + model.id + "/key","POST");
      if (version !== recordVersion) return;
      keyOutput.textContent = result.key;
      button.dataset.revealed = "true";
      button.textContent = "隐藏 API Key";
      message.textContent = "已记录本次查看。";
      hideTimer = setTimeout(hide,25_000);
    } catch (error) {
      if (version === recordVersion) message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  const message = make("p","","hint");
  message.setAttribute("role","status");
  body.append(button,message);
  function hide() {
    clearTimeout(hideTimer);
    keyOutput.textContent = "••••••••";
    button.dataset.revealed = "false";
    button.textContent = "显示完整 API Key";
  }
}
async function refresh() {
  $("refresh").disabled = true;
  $("admin-status").textContent = "";
  try {
    [users] = await Promise.all([request("/api/admin/users"),loadTemplateNames()]);
    const current = users.find(user => user.id === selected?.id) || users[0];
    if (current) await loadUser(current);
    else {
      selected = null;
      listUsers();
      $("details").replaceChildren(make("p","用户登录工作台后，会出现在这里。","muted"));
    }
  } catch (error) {
    if (!sessionEnded) $("admin-status").textContent = error.message;
  } finally {
    $("refresh").disabled = false;
  }
}
$("filter").oninput = listUsers;
$("refresh").onclick = refresh;
let recordScroll = 0;
function leaveRecord() {
  clearTimeout(hideTimer);
  recordVersion++;
  $("record-content").replaceChildren();
  $("record").hidden = true;
  $("admin-grid").hidden = sessionEnded;
  window.scrollTo(0,recordScroll);
}
$("close-record").onclick = leaveRecord;
window.addEventListener("pagehide",leaveRecord);
window.addEventListener("pageshow",event => { if (event.persisted) location.reload(); });
refresh();
