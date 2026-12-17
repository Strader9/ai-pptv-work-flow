"use strict";

const {$,make,request,upload,button} = window.adminApi;
const form = $("template-form");
const list = $("template-list");
const status = $("template-status");
const formStatus = $("form-status");
const editor = $("editor");
const editorTitle = $("editor-title");
const mediaRow = $("media-row");
const mediaHint = $("media-name");
const userName = $("doc-name");
const columnLabels = {video:"视频",title:"标题",visual:"画面文字",script:"旁白",image:"图片"};
let items = [];
let editingId = null;

const kindLabel = kind => kind === "video" ? "视频模板" : "画面模板";
const mediaLabel = url => {
  const mark = url.indexOf("?name=");
  if (mark < 0) return url.split("/").pop() || url;
  try { return decodeURIComponent(url.slice(mark + 6)); } catch { return url.split("/").pop() || url; }
};
const mediaHintText = "支持 mp4 / webm / mov，单个不超过 64MB；选好后会自动上传并填进上面的地址。";

function render() {
  $("template-count").textContent = items.length + " / 12 个";
  if (!items.length) {
    list.replaceChildren(make("p","还没有模板。","hint"));
    return;
  }
  list.replaceChildren(...items.map(row));
}

function row(item) {
  const article = make("article",undefined,"template-row");
  const head = make("div",undefined,"template-row-head");
  const title = make("div",undefined,"template-row-title");
  title.append(make("span",kindLabel(item.kind),"badge" + (item.kind === "video" ? " warn" : "")),make("strong",item.name));
  const actions = make("div",undefined,"template-row-actions");
  actions.append(button("编辑",() => startEdit(item)),removeButton(item));
  head.append(title,actions);
  article.append(head);
  article.append(make("p",item.description || "未填写一句话说明","hint"));
  article.append(make("p",item.kind === "video"
    ? (item.media
        ? (item.media.startsWith("/api/media/") ? "视频文件：" + mediaLabel(item.media) : "视频地址：" + item.media)
        : "还没有视频，请在表单里上传本地文件或填写地址")
    : "背景 " + item.bg + " · 文字 " + item.ink + " · 强调 " + item.accent,"hint template-meta"));
  if (item.kind === "video" && item.media) {
    const video = make("video",undefined,"template-video");
    video.src = lessonURL(item.media);
    video.controls = true;
    video.preload = "metadata";
    video.playsInline = true;
    article.append(video);
  }
  if (item.doc) {
    const details = make("details",undefined,"template-doc");
    details.append(make("summary","说明文件 · " + (item.doc_name || "未命名") + " · " + item.doc.length + " 字"));
    details.append(make("pre",item.doc,"record-text"));
    article.append(details);
  } else {
    article.append(make("p","缺少说明文件。","hint"));
  }
  return article;
}

function removeButton(item) {
  const remove = button("删除",() => {
    const wrap = make("span",undefined,"inline-confirm");
    const yes = button("确认删除",() => remove_template(item),"danger");
    const no = button("取消",render);
    wrap.append(yes,no);
    remove.replaceWith(wrap);
  },"danger");
  return remove;
}

async function remove_template(item) {
  status.textContent = "正在删除…";
  try {
    await request("/api/admin/templates/" + encodeURIComponent(item.id) + "/delete","POST",{});
    if (editingId === item.id) resetEditor();
    await load();
    status.textContent = "已删除模板「" + item.name + "」。";
  } catch (error) {
    status.textContent = error.message;
  }
}

async function load() {
  items = await request("/api/admin/templates");
  render();
}

function applyKind() {
  const kind = form.elements.kind.value;
  mediaRow.hidden = kind !== "video";
  $("production-settings").hidden = kind === "video";
}

function resetEditor() {
  form.reset();
  editingId = null;
  editorTitle.textContent = "新增模板";
  formStatus.textContent = "";
  form.elements.doc_name.value = "";
  form.elements.media.value = "";
  userName.textContent = "还没有选择文件，也可以直接在文本框里写。";
  mediaHint.textContent = mediaHintText;
  $("doc-file").value = "";
  $("media-file").value = "";
  applyKind();
}

function startEdit(item) {
  editingId = item.id;
  form.elements.name.value = item.name;
  form.elements.description.value = item.description || "";
  form.elements.kind.value = item.kind === "video" ? "video" : "slide";
  form.elements.bg.value = item.bg;
  form.elements.ink.value = item.ink;
  form.elements.accent.value = item.accent;
  form.elements.media.value = item.media || "";
  form.elements.doc.value = item.doc || "";
  form.elements.doc_name.value = item.doc_name || "";
  const production = JSON.parse(item.production || "{}");
  for (const [key,label] of Object.entries(columnLabels)) form.elements["column_"+key].value = production.columns?.[key] || label;
  form.elements.layout.value = production.layout || "auto";
  form.elements.motion.value = production.motion || "speech";
  form.elements.centered.checked = !!production.centered;
  form.elements.image_required.checked = !!production.imageRequired;
  form.elements.variables.value = (production.variables || []).join("，");
  form.elements.visual_pattern.value = production.visualPattern || "";
  userName.textContent = item.doc_name ? "已载入 " + item.doc_name : "还没有选择文件，也可以直接在文本框里写。";
  $("doc-file").value = "";
  $("media-file").value = "";
  mediaHint.textContent = item.media
    ? (item.media.startsWith("/api/media/") ? "当前视频：" + mediaLabel(item.media) + "，重新选择文件会替换它。" : "当前使用外部视频地址，重新选择文件会替换它。")
    : mediaHintText;
  applyKind();
  editorTitle.textContent = "编辑模板 · " + item.name;
  formStatus.textContent = "";
  status.textContent = "";
  editor.scrollIntoView({behavior:"smooth",block:"start"});
}

document.querySelectorAll('input[name="kind"]').forEach(input => input.addEventListener("change",applyKind));

$("doc-file").addEventListener("change",async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > 400_000) {
    formStatus.textContent = "说明文件超过 400KB，请精简后再上传。";
    event.target.value = "";
    return;
  }
  const text = await file.text();
  form.elements.doc.value = text;
  form.elements.doc_name.value = file.name;
  userName.textContent = "已载入 " + file.name + "（" + text.length + " 字）";
  formStatus.textContent = "";
});

$("media-file").addEventListener("change",async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > 64 * 1024 * 1024) {
    mediaHint.textContent = "视频文件超过 64MB，请压缩或裁剪后再上传。";
    formStatus.textContent = "视频文件超过 64MB，请压缩或裁剪后再上传。";
    event.target.value = "";
    return;
  }
  mediaHint.textContent = "正在上传 " + file.name + "…";
  formStatus.textContent = "";
  try {
    const uploaded = await upload(file);
    form.elements.media.value = uploaded.url;
    mediaHint.textContent = "已上传 " + uploaded.name + "（" + (uploaded.size / 1048576).toFixed(1) + " MB），保存模板后生效。";
  } catch (error) {
    mediaHint.textContent = "上传失败：" + error.message;
    event.target.value = "";
  }
});

$("reset-editor").onclick = resetEditor;

form.onsubmit = async event => {
  event.preventDefault();
  const submit = $("save-template");
  submit.disabled = true;
  formStatus.textContent = "";
  const payload = {
    name:form.elements.name.value.trim(),
    description:form.elements.description.value.trim(),
    kind:form.elements.kind.value,
    bg:form.elements.bg.value,
    ink:form.elements.ink.value,
    accent:form.elements.accent.value,
    media:form.elements.media.value.trim(),
    doc:form.elements.doc.value,
    doc_name:form.elements.doc_name.value.trim(),
    production:{
      columns:Object.fromEntries(Object.keys(columnLabels).map(key=>[key,form.elements["column_"+key].value])),
      layout:form.elements.layout.value,motion:form.elements.motion.value,
      centered:form.elements.centered.checked,imageRequired:form.elements.image_required.checked,
      variables:form.elements.variables.value,visualPattern:form.elements.visual_pattern.value
    }
  };
  try {
    if (editingId) {
      const updated = await request("/api/admin/templates/" + encodeURIComponent(editingId) + "/update","POST",payload);
      await load();
      status.textContent = "已保存模板「" + updated.name + "」。";
      resetEditor();
    } else {
      const created = await request("/api/admin/templates","POST",payload);
      await load();
      status.textContent = "已添加模板「" + created.name + "」，用户在用户端刷新后即可看到。";
      resetEditor();
    }
  } catch (error) {
    formStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
};

applyKind();
load().catch(error => {
  status.textContent = error.message;
});

async function configureVoice(save = false) {
  const select = $("global-voice");
  const submit = $("save-voice");
  select.disabled = submit.disabled = true;
  try {
    const config = save ? await request("/api/admin/voice","POST",{voice:select.value}) : await request("/api/lesson/voice");
    select.replaceChildren(...Object.entries(config.voices).map(([id,name]) => new Option(name,id)));
    select.value = config.voice;
    $("voice-message").textContent = save ? "已设为" + config.name : "";
  } catch (error) {
    $("voice-message").textContent = error.message;
  } finally {
    select.disabled = submit.disabled = !select.options.length;
  }
}
$("save-voice").onclick = () => configureVoice(true);
configureVoice();
