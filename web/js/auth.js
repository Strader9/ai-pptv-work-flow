"use strict";
const form = document.getElementById("account-form");
if (form) {
  const {action,area} = form.dataset;
  const button = form.querySelector("button");
  const status = document.getElementById("account-status");
  let invitation = action === "register" ? window.location.hash.slice(1) : "";
  if (action === "register") {
    history.replaceState(null,"",location.pathname);
    if (!/^[A-Za-z0-9_-]{43}$/.test(invitation)) {
      status.textContent = "邀请链接缺少有效的邀请信息，请联系管理员。";
      button.disabled = true;
    }
  }
  form.addEventListener("submit",async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (action !== "login" && data.password !== data.confirm) {
      status.textContent = "两次输入的密码不一致。";
      form.elements.confirm.focus();
      return;
    }
    delete data.confirm;
    data.area = area;
    if (action === "login") data.remember = !!form.elements.remember?.checked;
    if (action === "register") data.code = invitation;
    button.disabled = true;
    status.textContent = "";
    try {
      const response = await fetch(lessonURL("/api/auth/" + action),{
        method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error || "操作失败，请稍后重试。");
      invitation = "";
      form.reset();
      location.assign(lessonURL(result.destination));
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  });
  addEventListener("pagehide",() => form.reset());
}
