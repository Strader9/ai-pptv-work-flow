"use strict";

const {$,request} = window.adminApi;
const form = $("create-form");
const status = $("create-status");

form.onsubmit = async event => {
  event.preventDefault();
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  status.textContent = "";
  try {
    const created = await request("/api/admin/users","POST",{
      name:form.elements.name.value.trim(),
      email:form.elements.email.value.trim(),
      password:form.elements.password.value
    });
    $("created-text").textContent = created.name + "（" + created.email + "）的账号已创建，可以立即在登录页登录。";
    $("created").hidden = false;
    form.reset();
    $("created").scrollIntoView({behavior:"smooth",block:"start"});
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
};
