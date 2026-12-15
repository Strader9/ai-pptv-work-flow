"use strict";

const $ = (id) => document.getElementById(id);
const stepNames = ["选择模板", "提交稿件", "确认全稿", "逐页审图", "合成导出"];
const example = [
  ["读懂题目", "鸡和兔一共 35 只，共有 94 只脚。", "这道题给了我们两个条件：鸡和兔合起来有三十五只，脚一共有九十四只。我们要分别算出鸡和兔的数量。"],
  ["假设全是鸡", "35 × 2 = 70", "一只鸡有两只脚。假设笼子里全是鸡，三十五只鸡就有七十只脚。"],
  ["找出相差的脚", "94 − 70 = 24，每换一只多 2 只脚。", "实际比我们算的多了二十四只脚。把一只鸡换成一只兔，脚就增加两只。"],
  ["求答案并验算", "兔 12 只，鸡 23 只。", "二十四除以二等于十二，所以兔有十二只，鸡有二十三只。验算：十二乘四加二十三乘二，等于九十四。"]
];
const exampleSource = "用假设法讲鸡兔同笼。鸡和兔一共 35 只，共有 94 只脚，鸡兔各有多少只？";
const plantingSource = "植树问题：一条步道长144米，在步道的一侧植树，每隔12米种一棵，起点和终点都种。一共需要多少棵树？";
const plantingExample = [
  ["读懂题目","在一条长 144 米的步道一侧植树，每隔 12 米种一棵。起点和终点都种，一共需要多少棵树？","如果一条路分成十二段，就要种十二棵树吗？先别急着回答。步道全长一百四十四米，每隔十二米种一棵。注意，起点和终点都要种。"],
  ["画图找间隔","相邻两棵树之间的这段路，叫作一个间隔。","先画一条线段，表示整条步道。在起点种下第一棵树。向右走十二米，种下第二棵树。看，两棵树之间只有一个间隔。继续往右走，每隔十二米种一棵，一直种到终点。"],
  ["先算间隔数","144 ÷ 12 = 12（个）","现在，我们来数一数这条路有多少个间隔。全长一百四十四米，每个间隔长十二米。用一百四十四除以十二，正好是十二个间隔。"],
  ["再算树的棵数","12 + 1 = 13（棵）","每走完一个间隔，就在右端种下一棵树。走完十二个间隔，右边就添了十二棵树。别忘了，出发前，起点已经有一棵树了。十二加一等于十三，一共要种十三棵树。"],
  ["记住这个规律","两端都种时，树的棵数比间隔数多 1。","回到开头的问题。十二个间隔，为什么有十三棵树？因为两端都种，除了每个间隔右端的树，还得加上起点的那一棵。"]
];
const scenes = [
  {id:"garden", name:"户外步道",description:"草坡、步道和树木，适合植树、距离与自然观察",bg:"#e6f6ff",ink:"#16394a",accent:"#ad481e"},
  {id:"grid",name:"方格演算",description:"方格纸与分步算式，适合应用题与计算推导",bg:"#fffdf4",ink:"#173756",accent:"#ae3e22"}
];
const layouts = {text:"正文讲解",steps:"分步演示",compare:"左右对照",formula:"算式推导",trees:"植树线段图",animals:"鸡兔演示",array:"行列阵列"};
let templates = [
  { id:"classic", name:"清晰课件", description:"浅底红色重点", bg:"#fff7f4", ink:"#3d2127", accent:"#b61035" },
  { id:"board", name:"课堂板书", description:"墨绿底与暖色文字", bg:"#173e35", ink:"#fff3cc", accent:"#f7d986" },
  { id:"editorial", name:"知识卡片", description:"蓝色侧栏与大标题", bg:"#edf0fa", ink:"#26396d", accent:"#3c58a3" }
];
// 不使用模板时的中性版式：只根据标题与画面文字自动排版，不套用任何模板配色。
const bareTemplate = {
  id:"bare",
  key:"bare",
  name:"不使用模板",
  description:"只凭标题、画面要点与口播稿自动排版",
  bg:"#ffffff",
  ink:"#1b1a17",
  accent:"#c8c2b8"
};
const findTemplate = id => id === bareTemplate.id ? bareTemplate : scenes.find(template => template.id === id) || templates.find(template => template.id === id);
const state = { step:0, reached:0, source:"", draft:[], templateId:null, page:0, busy:false, video:null };
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
let models = [];
let defaultVideoPrompt = "";
let canSaveGlobalPrompt = false;
const modelKind = model => model.kind || "video";
const container = $("screen");
const form = $("model-form");
let project = {id:crypto.randomUUID(),revision:0};
let projectList = [];
let videoVersions = [];
let generationAbort = null;
let connected = false;
let switching = false;
let pendingSave = null;
let lastSaved = "";
let saveTimer;

function intro(title, description, eyebrow) {
  return `<div class="intro"><p class="eyebrow">${eyebrow}</p><h1 id="heading" tabindex="-1">${title}</h1><p class="muted">${description}</p></div>`;
}
function actions(next, back, disabled = false, secondary = "") {
  return `<div class="actions">${back ? `<button class="back" data-step="${state.step - 1}">${back}</button>` : ""}${secondary}<button class="primary" id="next" ${disabled ? "disabled" : ""}>${next}</button></div>`;
}
let audioUrl = null;
function show(step, focus = false) {
  if (reviewClipUrl) {
    $("review-clip")?.pause();
    URL.revokeObjectURL(reviewClipUrl);
    reviewClipUrl = null;
  }
  if (audioUrl) {
    $("narration")?.pause();
    URL.revokeObjectURL(audioUrl);
    audioUrl = null;
  }
  if (step>0 && !findTemplate(state.templateId)) step = 0;
  state.step = step;
  state.reached = Math.max(state.reached, step);
  $("steps").innerHTML = stepNames.map((name, index) => `<button data-step="${index}" ${index === step ? 'aria-current="step"' : ""} ${index > state.reached || state.busy ? "disabled" : ""} class="${index < step ? "done" : ""}">${index + 1}. ${name}</button>`).join("");
  [templateScreen, sourceScreen, draftScreen, slideScreen, exportScreen][step]();
  document.querySelectorAll("[data-step]").forEach(button => {
    button.onclick = () => {
      if (!state.busy && Number(button.dataset.step) !== state.step) show(Number(button.dataset.step), true);
    };
  });
  if (focus) {
    $("heading").focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  scheduleSave();
}
let previousVersion = null;
function discardPrevious() {
  if (previousVersion?.video) URL.revokeObjectURL(previousVersion.video.url);
  previousVersion = null;
}
function invalidate(lastStep) {
  discardPrevious();
  state.revisionNote = "";
  if (lastStep===1) {
    state.feedback = "";
    state.introSeconds = .8;
  }
  if (lastStep < 2) state.recommendation = "";
  state.reached = Math.min(lastStep, state.reached);
  if (state.video) URL.revokeObjectURL(state.video.url);
  state.video = null;
  $("steps").querySelectorAll("[data-step]").forEach(button => {
    button.disabled = Number(button.dataset.step) > state.reached || state.busy;
  });
}
function usageHint(target,characters) {
  const update = message => {
    const element = $(target);
    if (element===hint) element.textContent = message;
  };
  const hint = $(target);
  if (!hint) return;
  const estimated = Math.max(100,Math.ceil(characters*1.3));
  const base = "正文输入约 " + estimated.toLocaleString() + " token，另有分镜规则和模型输出。";
  update(base);
  api("/api/lesson/model-usage").then(usage => {
    if (!usage || typeof usage.requests!=="number") return;
    const daily = (usage.shared ? "公开体验今日已调用 " : "今日已调用 ") + usage.requests + " 次" +
      (usage.limit ? `，剩余 ${Math.max(0,usage.limit-usage.requests)} 次` : "") + "。";
    const measured = usage.measured ? "服务商已上报 " + usage.measured + " 次的用量，共 " + (usage.input_tokens+usage.output_tokens).toLocaleString() + " token。" : "";
    update(base + daily + measured);
  }).catch(() => {});
}

function sourceScreen() {
  const draftModels = models.filter(model => modelKind(model) === "draft");
  container.innerHTML = intro("把完整稿件变成讲解视频", "粘贴长稿、讲义或已有大纲。全稿生成完成后，统一确认内容。", "稿件制作") + `
  <div class="columns"><div class="panel">
  <div class="split"><h2><label for="source">原始稿件</label></h2><label class="file-label">导入 TXT / Markdown<input id="file" type="file" accept=".txt,.md,text/plain,text/markdown"></label></div>
  <textarea id="source" class="source" placeholder="在这里粘贴或输入稿件…">${esc(state.source)}</textarea>
  <div class="split ruled"><label>出稿模型<select id="draft-model"><option value="">默认出稿模型</option>${draftModels.map(model => `<option value="${esc(model.id)}">${esc(model.name)}</option>`).join("")}</select></label></div>
  <div class="split ruled"><span id="count" class="hint"></span><button class="primary" id="next">生成全稿</button></div><p class="hint" id="draft-usage"></p><p id="message" class="notice" role="status"></p>
  </div><aside class="panel"><h2>试用示例稿</h2><div class="example"><strong>植树问题</strong><p>体验线段、树木、间隔和算式逐步出现的板书动画。</p></div><div class="split"><button id="example-tree">载入植树示例</button><button id="example">鸡兔同笼</button></div></aside></div>`;
  const input = $("source");
  $("draft-model").value = draftModels.some(model => model.id === state.draftModel) ? state.draftModel : "";
  $("draft-model").onchange = event => { state.draftModel = event.target.value || null; };
  function update() {
    if (state.source !== input.value) {
      state.source = input.value;
      invalidate(1);
    }
    $("count").textContent = `${state.source.length.toLocaleString()} 字符`;
    $("next").disabled = state.busy || !input.value.trim();
  }
  let estimateTimer;
  input.oninput = () => {
    update();
    clearTimeout(estimateTimer);
    estimateTimer = setTimeout(() => {if (input.isConnected) usageHint("draft-usage",input.value.length);},350);
  };
  update();
  usageHint("draft-usage",input.value.length);
  $("example").onclick = () => { input.value = exampleSource; update(); input.focus(); };
  $("example-tree").onclick = () => { input.value = plantingSource; update(); input.focus(); };
  $("file").onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const content = await file.text();
      if (!input.isConnected || state.busy) return;
      input.value = content;
      update();
    } catch {
      if (input.isConnected) $("message").textContent = "读取失败，请重新选择文本文件。";
    } finally { event.target.value = ""; }
  };
  $("next").onclick = async () => {
    state.busy = true;
    const source = input.value.trim();
    input.disabled = $("example").disabled = $("example-tree").disabled = $("file").disabled = true;
    $("draft-model").disabled = true;
    $("steps").querySelectorAll("button").forEach(button => { button.disabled = true; });
    update();
    $("message").textContent = "正在生成整份讲解稿，请稍候…";
    let draft;
    try {
      const modelId = $("draft-model").value || null;
      ({draft} = await api("/api/draft","POST",{source,modelId}));
      state.draftModel = modelId;
    } catch (error) {
      if (error.status === 503 && [exampleSource,plantingSource].includes(source)) {
        draft = (source === plantingSource ? plantingExample : example).map(([title,visual,script]) => ({title,visual,script}));
      } else {
        state.busy = false;
        show(1);
        $("message").textContent = error.message;
        return;
      }
    }
    invalidate(1);
    Object.assign(state,{draft,slides:null,page:0,busy:false});
    show(2,true);
  };
}
function draftScreen() {
  container.innerHTML = intro("确认完整讲解稿", "检查标题、画面要点和口播稿，确认后生成画面。", `稿件审阅 · ${state.draft.length} 段`) +
    `<div class="panel">${state.draft.map((item,index) => `<details class="draft" open><summary>第 ${index + 1} 段 · <span>${esc(item.title)}</span></summary>
    <label>段落标题<input data-index="${index}" data-key="title" value="${esc(item.title)}"></label>
    <label>画面展示文字<textarea rows="2" data-index="${index}" data-key="visual">${esc(item.visual)}</textarea></label>
    <label>画面制作说明<textarea rows="2" data-index="${index}" data-key="direction">${esc(item.direction)}</textarea></label>
    <label>口播稿<textarea rows="3" data-index="${index}" data-key="script">${esc(item.script)}</textarea></label></details>`).join("")}
    <div class="split ruled"><strong>当前模板 · ${esc(findTemplate(state.templateId)?.name)}</strong><button id="plan-scenes">用模型推荐模板</button></div>
    <p class="hint" id="plan-usage"></p><p class="hint" id="plan-status" role="status">${esc(state.recommendation)}</p>
    <p id="message" class="notice" role="status"></p><p id="generate-scenes-status" class="notice" role="status"></p><span id="plan-elapsed" class="hint" aria-hidden="true" hidden></span>
    ${actions("确认全稿，生成画面","返回稿件",false,'<button id="skip-plan">跳过规划，先审图</button>')}</div>`;
  container.querySelectorAll("[data-key]").forEach(field => {
    field.oninput = () => {
      const index = Number(field.dataset.index);
      const key = field.dataset.key;
      state.draft[index][key] = field.value;
      delete state.draft[index].plan;
      if (key === "title") field.closest("details").querySelector("summary span").textContent = field.value;
      if (state.slides?.[index]) {
        state.slides[index] = {...state.slides[index],[key]:field.value};
        if (state.slides[index].plan?.manualLayout) {
          state.slides[index].plan = {layout:state.slides[index].plan.layout,manualLayout:true,cues:[]};
        } else {
          delete state.slides[index].plan;
        }
      }
      invalidate(2);
      $("skip-plan").hidden = false;
    };
  });
  bindDraftPlanning();
}
function confirmedDraft() {
  const ready = state.draft.length && state.draft.every(item => item.title.trim() && item.visual.trim() && item.script.trim());
  $("message").textContent = ready ? "" : "请补齐每段的标题、画面要点和口播稿。";
  return ready;
}
function templateCell(template) {
  const sample = template.kind === "video"
    ? (template.media
        ? `<div class="sample video-sample"><video class="sample-video" src="${esc(lessonURL(template.media))}#t=0.1" preload="metadata" muted playsinline aria-hidden="true"></video><span class="sample-play" aria-hidden="true">▶</span></div>`
        : `<div class="sample video-sample"><span class="sample-play" aria-hidden="true">▶</span><b>视频模板</b></div>`)
    : `<div class="sample scene-${esc(template.id)}"><b>${esc(template.name)}</b><i></i><i></i></div>`;
  const doc = template.doc
    ? `<details class="template-doc"><summary>说明文件${template.doc_name ? " · " + esc(template.doc_name) : ""}</summary><pre>${esc(template.doc)}</pre></details>`
    : "";
  const player = template.kind === "video" && template.media
    ? `<video class="template-player" src="${esc(lessonURL(template.media))}" controls preload="metadata" playsinline></video>`
    : "";
  return `<div class="template-cell"><button class="template" data-template="${esc(template.id)}" aria-pressed="${template.id === state.templateId}">${sample}<span>${esc(template.name)}${template.kind === "video" ? ' <em class="pill">视频</em>' : ""}</span><p class="hint">${esc(template.description)}</p></button>${player}${doc}</div>`;
}
function bareCell() {
  return `<div class="template-cell"><button class="template" data-template="bare" aria-pressed="${state.templateId === bareTemplate.id}">
    <div class="sample sample-bare scene-bare"><b>仅按内容排版</b><i></i><i></i></div>
    <span>不使用模板</span><p class="hint">不套用任何模板配色，只凭标题、画面要点与口播稿自动生成画面。</p></button></div>`;
}
function templateScreen() {
  const choices = [...scenes,...templates.filter(t => t.kind !== "video")];
  container.innerHTML = intro("选择画面模板", "先选定视频的画面风格，再提交稿件。", "画面制作") +
    `<div class="panel"><label for="video-prompt">项目视频生成提示词<textarea id="video-prompt" rows="3" maxlength="2000" placeholder="留空使用全局提示词。">${esc(state.videoPrompt)}</textarea></label>
    <details class="ruled"><summary>全局视频生成提示词</summary>${canSaveGlobalPrompt ?
      `<label>全局默认值<textarea id="global-video-prompt" rows="3" maxlength="2000" placeholder="例如：算式逐步展开，关键数字用浅黄色强调。">${esc(defaultVideoPrompt)}</textarea></label><button id="save-global-video-prompt">保存全局提示词</button><p id="global-prompt-status" class="notice" role="status"></p>` :
      `<p id="global-prompt-value">${esc(defaultVideoPrompt || "尚未设置全局提示词。")}</p>`}</details>
    </div>
    <div class="cards">${choices.map(templateCell).join("")}${bareCell()}</div>` +
    actions("继续，提交稿件","",!findTemplate(state.templateId));
  const promptField = $("video-prompt");
  promptField.oninput = () => { state.videoPrompt = promptField.value; };
  const saveGlobal = $("save-global-video-prompt");
  const openedDefault = defaultVideoPrompt;
  api("/api/lesson/video-prompt").then(config => {
    if (!promptField.isConnected || defaultVideoPrompt!==openedDefault || typeof config?.videoPrompt!=="string") return;
    defaultVideoPrompt = config.videoPrompt;
    const field = $("global-video-prompt");
    if (field && !field.disabled && field.value===openedDefault) field.value = defaultVideoPrompt;
    if ($("global-prompt-value")) $("global-prompt-value").textContent = defaultVideoPrompt || "尚未设置全局提示词。";
  }).catch(() => {});
  if (saveGlobal) saveGlobal.onclick = async () => {
    if (state.busy) return;
    const globalField = $("global-video-prompt");
    const status = $("global-prompt-status");
    saveGlobal.disabled = globalField.disabled = true;
    try {
      const config = await api("/api/admin/video-prompt","PUT",{videoPrompt:globalField.value});
      defaultVideoPrompt = config.videoPrompt;
      if (!promptField.isConnected) return;
      globalField.value = defaultVideoPrompt;
      status.textContent = "全局提示词已保存。";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      saveGlobal.disabled = globalField.disabled = false;
    }
  };
  for (const choice of choices) {
    const el = container.querySelector(".scene-" + CSS.escape(choice.id));
    if (el) {
      el.style.backgroundColor = choice.bg;
      el.style.color = choice.ink;
    }
  }
  container.querySelectorAll("[data-template]").forEach(button => {
    button.onclick = () => {
      const nextTemplate = button.dataset.template;
      if (state.templateId !== nextTemplate) invalidate(2);
      state.templateId = nextTemplate;
      $("next").disabled = false;
      container.querySelectorAll("[data-template]").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
    };
  });
  $("next").onclick = () => { if (findTemplate(state.templateId)) show(1,true); };
}
function bindDraftPlanning() {
  const choices = [...scenes,...templates.filter(t => t.kind !== "video")];
  const currentSlides = () => state.slides || state.draft.map(item => ({...structuredClone(item),centered:false}));
  let slides = currentSlides();
  const effectivePrompt = () => (state.videoPrompt || "").trim() || defaultVideoPrompt;
  const promptChanged = () => effectivePrompt() !== (state.appliedVideoPrompt || "");
  const needsPlanning = () => promptChanged() || slides.some(slide => !slide.plan);
  const automaticPages = () => slides.map(slide => slide.plan ? slide : {...slide,autoFallback:true,plan:{layout:"auto",cues:[]}});
  $("skip-plan").hidden = !needsPlanning();
  usageHint("plan-usage",JSON.stringify(slides).length + effectivePrompt().length);
  $("plan-scenes").onclick = async () => {
    if (state.busy || !confirmedDraft()) return;
    state.busy = true;
    container.querySelectorAll("button,input,textarea").forEach(b => b.disabled = true);
    $("plan-status").textContent = "正在分析稿件、分配图示和强调时点…";
    let error = "";
    try {
      const slides = state.slides || state.draft;
      const result = await api("/api/lesson/plan","POST",{
        slides,styles:[...choices.map(t => t.id),"bare"],modelId:state.draftModel || null,videoPrompt:state.videoPrompt
      });
      invalidate(2);
      const recommended = findTemplate(result.style);
      if (recommended) state.templateId = recommended.id;
      const fallback = new Set(result.fallbackPages);
      if (!fallback.size) state.appliedVideoPrompt = result.videoPrompt ?? effectivePrompt();
      state.slides = slides.map((slide,i) => fallback.has(i+1) && slide.plan ? slide :
        {...slide,plan:result.pages[i],autoFallback:fallback.has(i+1)});
      const autoPages = state.slides.filter(slide => slide.autoFallback).length;
      const notice = recommended ? `推荐「${recommended.name}」${result.reason ? " · " + result.reason : ""}。` : "请选择画面模板后继续。";
      state.recommendation = autoPages ? `${notice} ${autoPages} 页已用自动排版。` : notice;
    } catch (e) { error = e.message; }
    finally {
      state.busy = false;
      show(2);
      if (error) $("plan-status").textContent = error;
    }
  };
  let planning;
  function review(pages,notice = "") {
    Object.assign(state,{slides:pages,page:0,busy:false});
    show(3,true);
    $("review-plan-status").textContent = notice;
  }
  $("skip-plan").onclick = () => {
    if (!planning && !confirmedDraft()) return;
    planning?.abort();
    slides = currentSlides();
    review(automaticPages(),promptChanged() ? "已保留当前排版。返回审稿页生成画面即可应用新的提示词。" : "未规划的页面已用自动排版，可在逐页审图中调整。");
  };
  $("next").onclick = async () => {
    if (state.busy || !confirmedDraft()) return;
    slides = currentSlides();
    const refreshPlans = promptChanged();
    const pagesToPlan = slides.flatMap((slide,index) => refreshPlans || !slide.plan ? [index] : []);
    if (!pagesToPlan.length) {
      review(slides);
      return;
    }
    state.busy = true;
    planning = new AbortController();
    const timeout = AbortSignal.timeout(30_000);
    const signal = AbortSignal.any([planning.signal,timeout]);
    const skip = $("skip-plan");
    container.querySelectorAll("button,input,textarea").forEach(field => { if (field !== skip) field.disabled = true; });
    $("steps").querySelectorAll("button").forEach(button => { button.disabled = true; });
    const status = $("generate-scenes-status");
    status.textContent = `正在用模型规划 ${pagesToPlan.length} 页。可随时先审图。`;
    const elapsed = $("plan-elapsed");
    const started = performance.now();
    const updateElapsed = () => { elapsed.textContent = `已等待 ${Math.floor((performance.now()-started)/1000)} 秒`; };
    elapsed.hidden = false;
    updateElapsed();
    const timer = setInterval(updateElapsed,1000);
    skip.focus({preventScroll:true});
    try {
      const lesson = lessonPayload({slides,templateId:state.templateId,introSeconds:state.introSeconds});
      const planned = await api("/api/lesson/plan-export","POST",{
        ...lesson,slides:pagesToPlan.map(index => {
          const {plan,...slide} = slides[index];
          return refreshPlans ? {...slide,...(plan?.manualLayout && {plan:{layout:plan.layout,manualLayout:true,cues:[]}})} : slides[index];
        }),modelId:state.draftModel || null,videoPrompt:state.videoPrompt
      },false,signal);
      if (planning.signal.aborted) return;
      const pages = [...slides];
      const fallback = new Set(planned.fallbackPages);
      pagesToPlan.forEach((index,offset) => { pages[index] = {...planned.slides[offset],autoFallback:fallback.has(offset+1)}; });
      if (!fallback.size) state.appliedVideoPrompt = planned.videoPrompt ?? effectivePrompt();
      if (refreshPlans) invalidate(2);
      const autoPages = planned.fallbackPages?.length;
      review(pages,autoPages ? `${autoPages} 页已用自动排版，可在逐页审图中调整。` : "");
    } catch (error) {
      if (planning.signal.aborted) return;
      if (timeout.aborted || error.status===504) {
        review(automaticPages(),"模型响应超时，未规划的页面已用自动排版，可在逐页审图中调整。");
      } else if (error.status===503 && !state.draftModel && [plantingSource,exampleSource].includes(state.source)) {
        review(automaticPages());
      } else {
        state.busy = false;
        show(2);
        $("generate-scenes-status").textContent = error.message;
      }
    } finally {
      clearInterval(timer);
      planning = null;
    }
  };
}
function pageButtons(items) {
  return `<div class="pages" aria-label="画面列表">${items.map((item,index) => `<button data-page="${index}" ${index === state.page ? 'aria-current="true"' : ""} title="${esc(item.title)}">第 ${index + 1} 页</button>`).join("")}</div>`;
}
function selectPages() {
  container.querySelectorAll("[data-page]").forEach(button => {
    button.onclick = () => { state.page = Number(button.dataset.page); show(state.step); };
  });
}
let reviewQueue = Promise.resolve();
const reviewFrames = new Map();
let reviewClipUrl = null;
const reviewThumbnails = new Map();
function loadReviewThumbnails() {
  const strip = $("review-thumbnails");
  const lesson = lessonPayload();
  const key = JSON.stringify(lesson);
  const entries = Array.from(strip.querySelectorAll("[data-page]"));
  const cached = reviewThumbnails.get(key) || {};
  reviewThumbnails.set(key,cached);
  if (reviewThumbnails.size>4) reviewThumbnails.delete(reviewThumbnails.keys().next().value);
  const paint = (index,frame) => {
    if (strip.isConnected) entries[index].querySelector("canvas").getContext("2d").drawImage(frame,0,0);
  };
  const pending = [];
  entries.forEach((_,index) => cached[index] ? paint(index,cached[index]) : pending.push(index));
  reviewQueue = reviewQueue.then(async () => {
    for (let offset=0;offset<pending.length && strip.isConnected;offset+=12) {
      const batch = pending.slice(offset,offset+12);
      try {
        const blob = await api("/api/render/lesson","POST",{...lesson,thumbnails:batch},"preview");
        const image = await createImageBitmap(blob);
        for (let i=0;i<batch.length;i++) {
          const frame = document.createElement("canvas");
          frame.width = 240;
          frame.height = 135;
          frame.getContext("2d").drawImage(image,0,i*135,240,135,0,0,240,135);
          cached[batch[i]] = frame;
          paint(batch[i],frame);
        }
        image.close();
      } catch {
        return;
      }
    }
  });
}

function slideScreen() {
  const slide = state.slides[state.page];
  container.innerHTML = intro("逐页确认画面", "检查内容和排版。修改单页时，其他画面会继续保留。", `画面审阅 · ${esc((findTemplate(state.templateId) || bareTemplate).name)}`) +
    '<p class="notice" id="review-plan-status" role="status"></p>' +
    `<div class="columns"><div class="panel"><div id="review-thumbnails" class="thumbnail-strip" aria-label="分镜缩略图">${state.slides.map((item,index) =>
      `<button data-page="${index}" aria-current="${index===state.page?"page":"false"}"><canvas width="240" height="135" aria-hidden="true"></canvas><span>${index+1} · ${esc(item.title)}</span>${item.autoFallback ? '<span class="hint">自动排版</span>' : ''}</button>`).join("")}</div><div class="canvas-holder"><canvas id="canvas" width="960" height="540" aria-label="当前课件画面"></canvas><video id="review-clip" controls playsinline hidden></video></div><button id="play-page">播放本页动画</button></div>
    <aside class="panel"><h2>第 ${state.page + 1} 页设置</h2>${slide.autoFallback ? '<button id="retry-page">只重试本页分镜</button><p class="hint" id="review-model-usage"></p>' : ''}<label>图示方式<select id="layout"><option value="">按内容自动</option>${Object.entries(layouts).map(([id,name]) => `<option value="${id}" ${slide.plan?.layout === id ? "selected" : ""}>${name}</option>`).join("")}</select></label>
    <p class="hint">${(slide.plan?.cues || []).map(c => esc(c.at)+" → "+esc(c.focus)).join("<br>")}</p><label>画面标题<input id="slide-title" value="${esc(slide.title)}" maxlength="64"></label><label>画面文字<textarea id="slide-text" rows="4" maxlength="128">${esc(slide.visual)}</textarea></label><label>文字对齐<select id="align"><option value="left">左对齐</option><option value="center" ${slide.centered ? "selected" : ""}>居中</option></select></label><button id="reset-slide">恢复本页文案</button><p id="message" class="notice" role="status"></p></aside></div>` +
    actions("确认画面，去合成","返回审稿");
  selectPages();
  const canvas = $("canvas");
  const status = $("message");
  let revision = 0;
  let timer;
  if ($("retry-page")) {
    const button = $("retry-page");
    const retryStatus = $("review-plan-status");
    const updateUsage = () => usageHint("review-model-usage",JSON.stringify(slide).length);
    updateUsage();
    button.onclick = async () => {
      const version = revision;
      button.disabled = true;
      retryStatus.textContent = "正在重新规划本页…";
      try {
        const result = await api("/api/lesson/plan-export","POST",{
          ...lessonPayload(),slides:[slide],modelId:state.draftModel || null,videoPrompt:state.videoPrompt
        },false,AbortSignal.timeout(30_000));
        if (!canvas.isConnected) return;
        if (version!==revision) retryStatus.textContent = "本页已编辑，请按最新内容重试。";
        else if (result.fallbackPages?.length) retryStatus.textContent = "本次仍未得到可用分镜，已保留自动排版。";
        else {
          slide.plan = result.slides[0].plan;
          delete slide.autoFallback;
          invalidate(3);
          show(3);
          $("review-plan-status").textContent = "本页分镜已更新。";
        }
      } catch (error) {
        if (canvas.isConnected) retryStatus.textContent = error.name==="TimeoutError" ? "等待模型响应超时，可以重试。" : error.message;
      } finally {
        button.disabled = false;
        if (canvas.isConnected) updateUsage();
      }
    };
  }
  function paint(delay=0) {
    const version = ++revision;
    clearTimeout(timer);
    if (!slide.title.trim() || !slide.visual.trim()) {
      status.textContent = "补齐标题和画面文字后会自动刷新。";
      return;
    }
    status.textContent = "正在渲染成片画面…";
    const payload = {...lessonPayload(),preview:state.page};
    const key = JSON.stringify(payload);
    const cached = reviewFrames.get(key);
    if (cached) {
      canvas.getContext("2d").drawImage(cached,0,0);
      status.textContent = "当前为本页结束画面。";
      return;
    }
    timer = setTimeout(() => {
      reviewQueue = reviewQueue.then(async () => {
        if (!canvas.isConnected || version !== revision) return;
        try {
          const blob = await api("/api/render/lesson","POST",payload,"preview");
          const bitmap = await createImageBitmap(blob);
          if (canvas.isConnected && version === revision) {
            canvas.getContext("2d").drawImage(bitmap,0,0);
            status.textContent = "当前为本页结束画面。";
          }
          reviewFrames.get(key)?.close();
          reviewFrames.set(key,bitmap);
          if (reviewFrames.size>18) {
            const oldest = reviewFrames.keys().next().value;
            reviewFrames.get(oldest).close();
            reviewFrames.delete(oldest);
          }
        } catch (error) {
          if (canvas.isConnected && version === revision) status.textContent = error.message;
        }
      });
    },delay);
  }
  paint();
  setTimeout(() => { if (canvas.isConnected) loadReviewThumbnails(); },200);
  $("play-page").onclick = async event => {
    const button = event.currentTarget;
    const version = revision;
    button.disabled = true;
    status.textContent = "正在生成这一页的配音和动画…";
    try {
      const blob = await api("/api/render/lesson","POST",{...lessonPayload(),clip:state.page},true);
      if (!canvas.isConnected || version!==revision) return;
      if (reviewClipUrl) URL.revokeObjectURL(reviewClipUrl);
      reviewClipUrl = URL.createObjectURL(blob);
      const player = $("review-clip");
      player.src = reviewClipUrl;
      player.hidden = false;
      canvas.hidden = true;
      status.textContent = "本页动画预览。";
      await player.play().catch(() => {});
    } catch (error) {
      if (canvas.isConnected && version===revision) status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  const edit = () => {
    $("review-clip").pause();
    $("review-clip").hidden = true;
    canvas.hidden = false;
    $("message").textContent = "";
    if (slide.plan && slide.visual !== $("slide-text").value) {
      slide.plan.cues = slide.plan.cues.filter(c => $("slide-text").value.includes(c.focus));
    }
    Object.assign(slide,{title:$("slide-title").value,visual:$("slide-text").value,centered:$("align").value === "center"});
    invalidate(3);
    paint(300);
  };
  $("layout").onchange = e => {
    slide.plan = e.target.value ? {...slide.plan,layout:e.target.value,manualLayout:true,cues:slide.plan?.cues || []} : structuredClone(state.draft[state.page].plan ?? null);
    slide.autoFallback = !slide.plan;
    invalidate(3);
    show(3);
  };
  $("slide-title").oninput = $("slide-text").oninput = $("align").onchange = edit;
  $("reset-slide").onclick = () => {
    Object.assign(slide,{...structuredClone(state.draft[state.page]),centered:false,plan:structuredClone(state.draft[state.page].plan ?? null)});
    slide.autoFallback = !slide.plan;
    invalidate(3);
    show(3);
  };
  $("next").onclick = () => {
    const blank = state.slides.findIndex(item => !item.title.trim() || !item.visual.trim());
    if (blank >= 0) {
      $("message").textContent = `请补齐第 ${blank + 1} 页的标题和画面文字。`;
      return;
    }
    show(4,true);
  };
}
const revisionScopes = {auto:"自动判断",visual:"画面与分镜",text:"文稿、旁白与字幕",both:"画面和文稿"};

function revisionPanel() {
  const choices = models.filter(m => modelKind(m)==="draft");
  return `<section class="panel ruled revision-panel">
    <div class="split"><h2>修改意见</h2>
    <label>修改模型<select id="revision-model"><option value="">默认出稿模型</option>${choices.map(m => `<option value="${esc(m.id)}" ${state.draftModel===m.id?"selected":""}>${esc(m.name)}</option>`).join("")}</select></label></div>
    <label>修改范围<select id="revision-scope">${Object.entries(revisionScopes).map(([id,label]) =>
      `<option value="${id}" ${state.revisionScope===id?"selected":""}>${label}</option>`).join("")}</select></label>
    <textarea id="feedback" rows="3" maxlength="2000" aria-label="视频修改意见" placeholder="例如，把第 2 页的鸡兔移到右侧，把第 3 页的口播缩短成两句话。">${esc(state.feedback)}</textarea>
    <p class="hint">写明页码和希望得到的效果。需要限制修改内容时，可指定范围。修改口播后，旁白和字幕会一起更新。</p>
    <p class="hint" id="revision-usage"></p><p class="notice" id="revision-status" role="status">${esc(state.revisionNote)}</p>
    <div class="split"><div>${previousVersion ? '<button id="restore-version">切换版本</button>' : ""}</div><button id="revise" class="primary">提交意见并生成新版</button></div>
    </section>`;
}

function versionSnapshot() {
  const {video,slides,draft,source,templateId,introSeconds,revisionNote,recommendation} = state;
  return {video,slides,draft,source,templateId,introSeconds,revisionNote,recommendation};
}

function versionDifference(before,after) {
  const changes = [];
  if (before.templateId!==after.templateId) changes.push("画面模板");
  if (before.introSeconds!==after.introSeconds) changes.push("开场时长");
  const oldSlides = before.slides || [];
  for (const [index,slide] of after.slides.entries()) {
    const old = oldSlides[index] || {};
    const fields = [
      ["标题",slide.title!==old.title],
      ["画面文案",slide.visual!==old.visual],
      ["旁白和字幕",slide.script!==old.script],
      ["画面与分镜",JSON.stringify([slide.appearance,slide.plan,slide.centered])!==JSON.stringify([old.appearance,old.plan,old.centered])]
    ].filter(([,changed]) => changed).map(([label]) => label);
    if (fields.length) changes.push("第 " + (index+1) + " 页 · " + fields.join("、"));
  }
  return changes;
}

function exportScreen() {
  container.innerHTML = intro("渲染并导出教学视频", "按已审定的分镜合成视频。成片后会调用所选文字模型复核稿件与分镜。", "成片制作") +
    `<div class="columns"><div class="panel">${state.video ? `<div class="canvas-holder"><video controls playsinline src="${esc(lessonURL(state.video.url))}"></video></div>` : `${pageButtons(state.slides)}<div class="canvas-holder"><canvas id="canvas" width="960" height="540" aria-label="已确认的画面"></canvas></div>`}
    <div class="ruled"><span class="pill">1080p · 16:9 · 有声 MP4</span><p id="export-status" class="hint" role="status">${state.video ? "教学视频已生成。" : "生成后可在这里播放和下载成片。"}</p><progress id="progress" hidden aria-label="正在渲染视频"></progress><button id="cancel-render" hidden>取消生成</button>
    ${state.video?.quality?.checked ? `<details class="ruled"><summary>成片检查 · ${state.video.quality.warnings.length ? "有提示" : "通过"}</summary>
      <p class="hint">已检查视频和音轨能完整解码，并核对分辨率、帧数和时长。</p>
      ${state.video.quality.warnings.map(warning => `<p class="hint">${esc(warning)}</p>`).join("")}
      <p class="hint" id="model-review-status">${state.video.quality.modelReview ?
        (state.video.quality.modelReview.findings.length ? "模型复核发现以下问题。" : "模型复核未发现稿件与分镜中的明显矛盾。") :
        (state.video.reviewPending ? "正在复核稿件和分镜…" : esc(state.video.reviewError || ""))}</p>
      <div id="model-review-findings">${(state.video.quality.modelReview?.findings || []).map(finding => `<p class="hint">第 ${finding.page} 页 · ${esc(finding.message)}</p>`).join("")}</div>
    </details>` : ""}</div></div>
    <aside class="panel"><h2>旁白</h2><p id="current-voice">正在读取全局音色…</p><p class="hint">试听和导出时，口播文字将发送到 Edge TTS 在线合成。</p><button id="speak">试听第 ${state.page+1} 页</button><audio controls hidden id="narration"></audio><p id="voice-status" class="notice" role="status"></p></aside></div>
    ${state.video && previousVersion?.video ? `<details class="panel ruled version-compare">
      <summary>对比上一版和当前版</summary>
      <p class="hint">${esc(versionDifference(previousVersion,state).join(" / ") || "两版使用相同的分镜与文稿。")}</p>
      <div class="columns">
        <figure><figcaption>上一版</figcaption><video controls playsinline preload="metadata" src="${esc(lessonURL(previousVersion.video.url))}"></video></figure>
        <figure><figcaption>当前版</figcaption><video controls playsinline preload="metadata" src="${esc(lessonURL(state.video.url))}"></video></figure>
      </div>
    </details>` : ""}
    ${videoVersions.length ? `<div class="panel ruled split"><label>历史成片<select id="saved-video"><option value="">选择版本</option>${videoVersions.map((v,index) => `<option value="${esc(v.id)}">第 ${videoVersions.length-index} 版 · ${esc(v.created_at)}</option>`).join("")}</select></label><button id="restore-saved">打开版本</button></div>` : ""}
    <div class="actions"><button class="back" data-step="3">返回审图</button><button id="render-video" class="${state.video ? "" : "primary"}">${state.video ? "重新渲染" : "生成教学视频"}</button>${state.video ? `<a class="download primary" href="${esc(lessonURL(state.video.url))}" download="教学讲解.mp4">下载 MP4</a>` : ""}</div>${state.video ? revisionPanel() : ""}`;
  if (!state.video && !state.busy) {
    const canvas = $("canvas");
    const status = $("export-status");
    const payload = {...lessonPayload(),preview:state.page};
    reviewQueue = reviewQueue.then(async () => {
      if (!canvas.isConnected) return;
      const key = JSON.stringify(payload);
      try {
        const cached = reviewFrames.get(key);
        const frame = cached || await createImageBitmap(await api("/api/render/lesson","POST",payload,"preview"));
        try {
          if (canvas.isConnected) canvas.getContext("2d").drawImage(frame,0,0);
        } finally {
          if (!cached) frame.close();
        }
      } catch (error) {
        if (canvas.isConnected) status.textContent = error.message;
      }
    });
  }
  selectPages();
  const label = $("current-voice");
  api("/api/lesson/voice").then(config => {
    label.textContent = config.name + " · " + config.rate + " · 全局配音";
  }).catch(e => { label.textContent = e.message; });
  $("speak").onclick = async event => {
    const button = event.currentTarget;
    const status = $("voice-status");
    const player = $("narration");
    player.pause();
    const revise = $("revise");
    button.disabled = $("render-video").disabled = true;
    if (revise) revise.disabled = true;
    status.textContent = "正在合成当前页旁白…";
    try {
      const blob = await api("/api/render/lesson","POST",{
        title:"试听",source:"",slides:[state.slides[state.page]],audioOnly:true
      },"audio");
      if (!button.isConnected) return;
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = URL.createObjectURL(blob);
      player.src = audioUrl;
      player.hidden = false;
      status.textContent = "";
      await player.play().catch(() => { status.textContent = "点击播放器试听。"; });
    } catch (error) {
      status.textContent = error.message;
    } finally {
      if (button.isConnected) {
        button.disabled = $("render-video").disabled = false;
        if (revise) revise.disabled = false;
      }
    }
  };
  if (!state.busy) usageHint("revision-usage",JSON.stringify(state.slides).length+(state.feedback||"").length);
  const restoreSaved = $("restore-saved");
  if (restoreSaved) restoreSaved.onclick = async () => {
    const id = $("saved-video").value;
    if (!id || state.busy) return;
    const prefix = "/api/projects/" + project.id + "/versions/" + id;
    state.busy = true;
    restoreSaved.disabled = true;
    try {
      const snapshot = await api(prefix);
      discardPrevious();
      previousVersion = versionSnapshot();
      Object.assign(state,snapshot,{page:0,video:{id,url:prefix+"/video",quality:snapshot.quality}});
      state.busy = false;
      show(4);
    } catch (error) {
      $("export-status").textContent = error.message;
    } finally {
      state.busy = false;
      restoreSaved.disabled = false;
    }
  };
  $("render-video").onclick = () => renderVideo();
  if (!state.video) return;
  if (state.draftModel && !$("revision-model").value) {
    $("revision-status").textContent = "原模型已不可用，请重新选择修改模型。";
    $("revision-model").selectedIndex = -1;
  }
  $("revision-model").onchange = e => {
    state.draftModel = e.target.value || null;
    scheduleSave();
  };
  $("revision-scope").onchange = e => {
    state.revisionScope = e.target.value;
    scheduleSave();
  };
  $("feedback").oninput = e => {
    state.feedback = e.target.value;
    scheduleSave();
  };
  $("revise").onclick = () => {
    const feedback = $("feedback").value.trim();
    if (!feedback) {
      $("revision-status").textContent = "请先填写修改意见。";
      $("feedback").focus();
      return;
    }
    if ($("revision-model").selectedIndex===-1) {
      $("revision-model").focus();
      return;
    }
    state.draftModel = $("revision-model").value || null;
    return renderVideo(feedback);
  };
  if ($("restore-version")) $("restore-version").onclick = () => {
    const current = versionSnapshot();
    Object.assign(state,previousVersion);
    previousVersion = current;
    show(4);
    $("export-status").textContent = "已切换版本，讲稿与分镜已同步。";
  };
}
function lessonPayload(version=state) {
  const title = $("project-title").value.trim();
  const topic = title && title !== "未命名项目" ? title : state.source.includes("植树") ? "植树问题" : /鸡兔同笼|鸡和兔/.test(state.source) ? "鸡兔同笼" : version.slides[0].title.slice(0,100);
  const {id,kind,bg,ink,accent} = findTemplate(version.templateId) || bareTemplate;
  const theme = kind === "video" || id === "board" ? undefined : {bg,ink,accent:id === "bare" ? ink : accent};
  return {
    title:topic,source:state.source,slides:version.slides,theme,style:kind === "video" ? "board" : id,
    introSeconds:version.introSeconds ?? .8
  };
}
function followRenderProgress(job,signal,report) {
  const progress = $("progress");
  const labels = {queued:"等待渲染",speech:"合成旁白",frames:"绘制动画",assemble:"合成视频",check:"检查成片"};
  let active = true;
  let timer;
  async function refresh() {
    try {
      const current = await api("/api/render/progress/" + job,"GET",undefined,false,signal);
      if (!active || signal.aborted) return;
      const {stage,done,total,page,reused} = current;
      const label = labels[stage] || "等待渲染";
      if (Number.isFinite(done) && total>0) {
        progress.max = total;
        progress.value = done;
      } else {
        progress.removeAttribute("value");
      }
      report(label + (page ? " · 第 " + page + " 页" : "") +
        (done!==undefined ? " · " + done + " / " + total : "") +
        (reused ? " · 已复用 " + reused + " 页" : ""));
    } catch {}
    if (active && !signal.aborted) timer = setTimeout(refresh,750);
  }
  refresh();
  return () => {active = false; clearTimeout(timer);};
}

async function renderVideo(feedback="") {
  if (state.busy) return;
  state.busy = true;
  show(4);
  container.querySelectorAll("button, select, textarea").forEach(el => { el.disabled = true; });
  $("project-title").disabled = $("open-models").disabled = true;
  $("progress").hidden = false;
  generationAbort = new AbortController();
  const signal = generationAbort.signal;
  const cancel = $("cancel-render");
  cancel.hidden = cancel.disabled = false;
  cancel.onclick = () => generationAbort.abort();
  const report = message => {
    $("export-status").textContent = message;
    if (feedback) $("revision-status").textContent = message;
  };
  let failure = "";
  let stopProgress;
  let createdVideo;
  try {
    let candidate = versionSnapshot();
    if (feedback) {
      report("正在将修改意见提交给文字模型…");
      const result = await api("/api/lesson/revise","POST",{
        feedback,scope:state.revisionScope || "auto",modelId:state.draftModel || null,slides:state.slides,style:state.templateId,
        styles:[...scenes,...templates.filter(t => t.kind!=="video"),bareTemplate].map(t => t.id),
        introSeconds:state.introSeconds ?? .8
      },false,signal);
      if (!findTemplate(result.style)) throw new Error("模板已不可用，请重新选择。");
      const changes = [];
      if (result.changed.length) changes.push("第 " + result.changed.join("、") + " 页");
      if (result.style!==state.templateId) changes.push(findTemplate(result.style).name);
      if (result.introSeconds!==(state.introSeconds ?? .8)) changes.push("开场 " + result.introSeconds + " 秒");
      candidate = {
        slides:result.slides,templateId:result.style,introSeconds:result.introSeconds,
        draft:state.draft.map((page,index) => {
          const prior = state.slides[index];
          const next = result.slides[index];
          const entries = ["title","visual","script"].filter(field => prior && next && prior[field]!==next[field]);
          if (!entries.length) return page;
          return {...page,...Object.fromEntries(entries.map(field => [field,next[field]])),plan:next.plan || null};
        }),
        revisionNote:"已更新" + changes.join(" · ") + "。" + result.summary,recommendation:""
      };
    }
    report("已提交渲染队列。完成配音、绘制和编码后自动保存成片。");
    await saveProject();
    const job = crypto.randomUUID();
    stopProgress = followRenderProgress(job,signal,report);
    const video = await api("/api/render/lesson","POST",{
      ...lessonPayload(candidate),job,archive:{projectId:project.id,templateId:candidate.templateId,draft:candidate.draft}
    },false,signal);
    videoVersions = [{id:video.id,created_at:new Date().toLocaleString("zh-CN")},...videoVersions];
    if (feedback) {
      discardPrevious();
      previousVersion = versionSnapshot();
      Object.assign(state,candidate,{feedback:""});
    } else {
      if (state.video) URL.revokeObjectURL(state.video.url);
      state.slides = candidate.slides;
    }
    state.video = createdVideo = video;
  } catch (error) {
    failure = signal.aborted ? "已取消生成。" : error.message;
  } finally {
    stopProgress?.();
    generationAbort = null;
    state.busy = false;
    $("project-title").disabled = false;
    $("open-models").disabled = !connected;
    show(4);
    if (failure) report(failure);
    else if (feedback) container.querySelector("video")?.scrollIntoView({behavior:"smooth",block:"center"});
  }
  if (createdVideo) reviewGeneratedVersion(createdVideo,project.id,state.draftModel || null);
}
async function reviewGeneratedVersion(video,projectId,modelId) {
  if (!video.quality?.checked || video.quality.modelReview) return;
  video.reviewPending = true;
  if (state.step===4 && state.video===video) $("model-review-status").textContent = "正在复核稿件和分镜…";
  try {
    video.quality = await api("/api/projects/" + projectId + "/versions/" + video.id + "/review","POST",{modelId});
  } catch (error) {
    video.reviewError = error.status===503 ? "未配置模型复核。" : "模型复核暂不可用：" + error.message;
  } finally {
    video.reviewPending = false;
    if (state.step===4 && state.video===video && $("model-review-status")) {
      const findings = video.quality.modelReview?.findings || [];
      $("model-review-status").textContent = video.reviewError || (findings.length ?
        "模型复核发现以下问题。" : "模型复核未发现稿件与分镜中的明显矛盾。");
      $("model-review-findings").replaceChildren(...findings.map(finding => {
        const element = document.createElement("p");
        element.className = "hint";
        element.textContent = "第 " + finding.page + " 页 · " + finding.message;
        return element;
      }));
    }
  }
}


const defaultConfig = {
  name:"DeepSeek 出稿",model:"deepseek-v4.1-flash",endpoint:"https://token.aitoolbox.xin/v1/chat/completions",
  auth:"Bearer Token",authHeader:""
};
function authFields() {
  const auth = form.elements.auth.value;
  const customHeader = auth === "自定义请求头";
  $("header-field").hidden = !customHeader;
  form.elements.authHeader.disabled = !customHeader;
  $("key-field").hidden = auth === "无鉴权";
  $("clear-key-field").hidden = auth === "无鉴权" || !models.find(model => model.id === $("saved-models").value)?.hasKey;
  $("api-key").value = "";
  $("config-status").textContent = "";
}
function loadModel(id) {
  $("preset-row").hidden = Boolean(id);
  $("model-preset").value = "";
  const config = models.find(model => model.id === id) || defaultConfig;
  for (const name of Object.keys(defaultConfig)) form.elements[name].value = config[name] ?? defaultConfig[name];
  authFields();
  $("clear-key").checked = false;
  $("key-hint").textContent = config.hasKey ? "已加密保存。留空保留原 Key，填入新值可替换。" : "填写后随接口配置一起加密保存。";
}
function openModels() {
  const available = models.filter(model => modelKind(model) === "draft");
  $("saved-models").innerHTML = '<option value="">新建配置</option>' + available.map(model => `<option value="${esc(model.id)}">${esc(model.name)}</option>`).join("");
  const selected = $("draft-model")?.value || state.draftModel;
  $("saved-models").value = available.some(model => model.id === selected) ? selected : "";
  loadModel($("saved-models").value);
  $("models").showModal();
}
function getConfig() {
  if (!form.reportValidity()) return null;
  const config = Object.fromEntries(new FormData(form));
  config.kind = "draft";
  if (new URL(config.endpoint).protocol !== "https:") {
    $("config-status").textContent = "提交地址需要使用 HTTPS。";
    return null;
  }
  return config;
}
$("model-preset").onchange = event => {
  const model = event.target.value;
  if (!model) return;
  form.elements.model.value = model;
  form.elements.name.value = event.target.selectedOptions[0].text;
  form.elements.endpoint.value = defaultConfig.endpoint;
  form.elements.auth.value = defaultConfig.auth;
  authFields();
};
$("open-models").onclick = openModels;
$("close-models").onclick = () => $("models").close();
$("models").addEventListener("close", () => { $("api-key").value = ""; });
$("saved-models").onchange = event => loadModel(event.target.value);
form.elements.auth.onchange = authFields;
$("test-model").onclick = () => {
  const config = getConfig();
  if (!config) return;
  const stored = models.find(model => model.id === $("saved-models").value)?.hasKey;
  if (config.auth !== "无鉴权" && !$("api-key").value.trim() && (!stored || $("clear-key").checked)) {
    $("config-status").textContent = "请输入 API Key 或保留已保存的 Key。";
    $("api-key").focus();
    return;
  }
  $("config-status").textContent = "配置格式通过。生成全稿时会调用接口。";
};
form.onsubmit = async event => {
  event.preventDefault();
  if (!connected || $("save-model").disabled) return;
  const config = getConfig();
  if (!config) return;
  const id = $("saved-models").value || crypto.randomUUID();
  const key = $("api-key").value.trim();
  $("save-model").disabled = true;
  try {
    const saved = await api("/api/models/" + id,"PUT",{...config,key,clearKey:$("clear-key").checked && !key});
    models = [...models.filter(model => model.id !== id),saved];
    state.draftModel = id;
    $("models").close();
    if (state.step === 1 || state.step === 4) show(state.step);
    scheduleSave();
  } catch (error) {
    $("config-status").textContent = error.message;
  } finally {
    $("save-model").disabled = false;
  }
};

async function api(path,method = "GET",data,binary = false,signal) {
  const response = await fetch(lessonURL(path),{
    method,signal,cache:"no-store",headers:data ? {"Content-Type":"application/json"} : {},
    body:data ? JSON.stringify(data) : undefined
  });
  if (binary && response.ok && response.headers.get("content-type")?.includes(binary === "preview" ? "image/png" : binary === "audio" ? "audio/wav" : "video/mp4")) return response.blob();
  const result = await response.json().catch(() => null);
  if (response.status === 401 || (response.redirected && !result)) {
    connected = false;
    clearTimeout(saveTimer);
    $("api-key").value = "";
    $("models").close();
    $("open-models").disabled = $("save-project").disabled = true;
    $("workbench-tools").hidden = $("steps").hidden = container.hidden = true;
    $("user-auth-alert").hidden = false;
    throw new Error("请重新登录。");
  }
  if (!response.ok || result === null) {
    const error = new Error(result?.error || "服务器连接失败，请重试。");
    error.status = response.status;
    throw error;
  }
  return result;
}
function projectSnapshot() {
  const {source,draft,slides,templateId,page,step,reached,draftModel,recommendation,feedback,introSeconds,revisionNote,revisionScope,videoPrompt,appliedVideoPrompt} = state;
  return {title:$("project-title").value.trim() || "未命名项目",content:{workflowVersion:2,source,draft,slides,templateId,page,step,reached,draftModel,recommendation,feedback,introSeconds,revisionNote,revisionScope,videoPrompt,appliedVideoPrompt,videoId:state.video?.id}};
}
function listProjects() {
  $("project-list").innerHTML = '<option value="">新建项目</option>' + projectList.map(item => `<option value="${esc(item.id)}">${esc(item.title)}</option>`).join("");
  $("project-list").value = project.revision ? project.id : "";
}
function scheduleSave() {
  if (!connected || switching) return;
  clearTimeout(saveTimer);
  const current = projectSnapshot();
  if (project.revision || current.content.source.trim() || $("project-title").value.trim()) {
    saveTimer = setTimeout(() => { saveProject().catch(() => {}); },800);
  }
}
async function saveProject() {
  if (!connected) return;
  clearTimeout(saveTimer);
  if (pendingSave) {
    await pendingSave;
    return saveProject();
  }
  const snapshot = projectSnapshot();
  const serialized = JSON.stringify(snapshot);
  if (serialized === lastSaved || (!project.revision && !snapshot.content.source.trim() && !$("project-title").value.trim())) return;
  $("save-status").textContent = "正在保存…";
  pendingSave = api("/api/projects/" + project.id,"PUT",{...snapshot,revision:project.revision}).then(result => {
    project.revision = result.revision;
    lastSaved = serialized;
    projectList = [{id:project.id,title:snapshot.title},...projectList.filter(item => item.id !== project.id)];
    listProjects();
    $("save-status").textContent = "已保存到服务器";
  });
  try {
    await pendingSave;
  } catch (error) {
    $("save-status").textContent = error.message;
    throw error;
  } finally {
    pendingSave = null;
  }
}
async function switchProject(id) {
  if (switching || state.busy) {
    listProjects();
    return;
  }
  switching = true;
  $("project-list").disabled = true;
  $("project-title").disabled = true;
  container.inert = true;
  try {
    await saveProject();
    const record = id ? await api("/api/projects/" + id) : null;
    const history = id ? await api("/api/projects/" + id + "/versions") : [];
    videoVersions = history;
    if (state.video) URL.revokeObjectURL(state.video.url);
    discardPrevious();
    const content = record?.content || {};
    const {template:legacyTemplate,...saved} = content;
    Object.assign(state,{source:"",draft:[],slides:null,templateId:null,page:0,step:0,reached:0,video:null,recommendation:"",draftModel:null,feedback:"",introSeconds:.8,revisionNote:"",revisionScope:"auto",videoPrompt:"",appliedVideoPrompt:""},saved);
    if (!Object.hasOwn(saved,"templateId") && legacyTemplate === -1) state.templateId = bareTemplate.id;
    if (record && saved.workflowVersion!==2) {
      if (state.step===0) state.step = 1;
      else if (state.step===1) state.step = 2;
      state.reached = [1,2,2,3,4][state.reached] ?? 0;
    }
    const activeVersion = history.find(version => version.id===saved.videoId);
    if (activeVersion) {
      state.video = {id:saved.videoId,url:"/api/projects/" + id + "/versions/" + saved.videoId + "/video",
        quality:activeVersion.quality};
    }
    const needsTemplate = state.reached > 2 && !findTemplate(state.templateId);
    if (needsTemplate) {
      state.templateId = null;
      state.step = 0;
      state.reached = 2;
    }
    project = record ? {id:record.id,revision:record.revision} : {id:crypto.randomUUID(),revision:0};
    $("project-title").value = record?.title || "";
    lastSaved = record ? JSON.stringify(projectSnapshot()) : "";
    $("save-status").textContent = needsTemplate ? "请重新选择模板。稿件和逐页编辑已保留。" : record ? "已从服务器打开" : "项目会自动保存";
    show(state.step,true);
  } catch (error) {
    $("save-status").textContent = error.message;
  } finally {
    listProjects();
    $("project-list").disabled = false;
    $("project-title").disabled = false;
    container.inert = false;
    switching = false;
  }
}
async function initialize() {
  show(0);
  try {
    const user = await api("/api/me");
    const [loadedModels,loadedProjects,loadedTemplates,promptConfig] = await Promise.all([
      api("/api/models"),api("/api/projects"),api("/api/templates").catch(() => null),api("/api/lesson/video-prompt").catch(() => null)
    ]);
    models = loadedModels;
    projectList = loadedProjects;
    canSaveGlobalPrompt = user.admin;
    defaultVideoPrompt = promptConfig?.videoPrompt || "";
    if (Array.isArray(loadedTemplates) && loadedTemplates.length) templates = loadedTemplates;
    $("admin-link").hidden = !user.admin;
    $("open-models").disabled = $("save-project").disabled = false;
    connected = true;
    $("new-workbench-video").disabled = false;
    if (state.step===0 && !state.templateId && projectList.length) await switchProject(projectList[0].id);
    else if (state.step <= 1 && !state.busy) show(state.step);
    listProjects();
    $("save-status").textContent = "项目会自动保存";
    scheduleSave();
  } catch (error) {
    $("save-status").textContent = error.message;
  }
}
container.addEventListener("input",scheduleSave);
container.addEventListener("change",scheduleSave);
container.addEventListener("click",scheduleSave);
$("project-title").addEventListener("input",scheduleSave);
$("project-list").onchange = event => switchProject(event.target.value);
$("new-workbench-video").onclick = () => switchProject(null);
$("save-project").onclick = () => { saveProject().catch(() => {}); };
window.addEventListener("pagehide",() => { $("api-key").value = ""; });
window.addEventListener("pageshow",event => { if (event.persisted) location.reload(); });
initialize();
