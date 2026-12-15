"use strict";

const {$,request} = window.adminApi;
const form = $("invite-form");
const status = $("invite-status");

form.onsubmit = async event => {
  event.preventDefault();
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  status.textContent = "";
  $("invite-result").hidden = true;
  try {
    const created = await request("/api/auth/invitations","POST",{email:form.elements.email.value.trim()});
    const link = new URL(lessonURL(created.path),location.origin).href;
    $("invite-link").value = link;
    $("invite-result").hidden = false;
    $("invite-link").focus();
    $("invite-link").select();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
};

$("copy-invite").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("invite-link").value);
    status.textContent = "邀请链接已复制。";
  } catch {
    $("invite-link").focus();
    $("invite-link").select();
    status.textContent = "请复制已选中的链接。";
  }
};
