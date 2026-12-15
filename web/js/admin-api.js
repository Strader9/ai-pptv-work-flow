"use strict";

window.adminApi = (() => {
  const $ = id => document.getElementById(id);
  function make(tag,text,classes) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (classes) element.className = classes;
    return element;
  }
  function endSession(status) {
    const alert = $("admin-auth-alert");
    if (!alert) return;
    $("admin-auth-message").textContent = status === 403 ? "当前账号没有管理权限，请切换账号。" : "登录已经失效，请重新登录。";
    alert.hidden = false;
  }
  async function request(path,method = "GET",payload = {}) {
    const response = await fetch(lessonURL(path),{
      method,cache:"no-store",
      headers:method === "POST" ? {"Content-Type":"application/json"} : {},
      body:method === "POST" ? JSON.stringify(payload) : undefined
    });
    const data = await response.json().catch(() => null);
    if (response.status === 401 || response.status === 403 || (response.redirected && !data)) {
      endSession(response.status);
      throw new Error(response.status === 403 ? "当前账号没有管理权限。" : "登录已经失效，请重新登录。");
    }
    if (!response.ok || !data) throw new Error(data?.error || "服务器没有返回数据，请重试。");
    return data;
  }
  async function upload(file) {
    const response = await fetch(lessonURL("/api/admin/media?name=" + encodeURIComponent(file.name)),{
      method:"POST",cache:"no-store",
      headers:{"Content-Type":file.type || "application/octet-stream"},
      body:file
    });
    const data = await response.json().catch(() => null);
    if (response.status === 401 || response.status === 403) {
      endSession(response.status);
      throw new Error(response.status === 403 ? "当前账号没有管理权限。" : "登录已经失效，请重新登录。");
    }
    if (!response.ok || !data) throw new Error(data?.error || "视频上传失败，请重试。");
    return data;
  }
  function button(label,action,classes) {
    const element = make("button",label,classes);
    element.type = "button";
    element.onclick = action;
    return element;
  }
  return {$,make,request,upload,button};
})();
