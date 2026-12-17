const defaultSubmissionColumns = {video:"视频",title:"标题",visual:"画面文字",script:"旁白",image:"图片"};
let sharedWorkspace = false;
const batchSelection = new Set();
let batchReview = [];
let batchView = null;

function addBatchReviewNavigation(header) {
  const index = batchReview.indexOf(project.id);
  if (index<0) return;
  const bar = document.createElement("div");
  bar.className = "batch-review-nav";
  bar.innerHTML = '<button id="back-to-batch">返回批量任务</button><span>已选视频 '+(index+1)+' / '+batchReview.length+'</span>'+
    '<button id="prev-video">上一条</button><button id="next-video">下一条</button>';
  header.before(bar);
  $("back-to-batch").onclick = openBatch;
  $("prev-video").disabled = index===0;
  $("next-video").disabled = index===batchReview.length-1;
  $("prev-video").onclick = () => switchProject(batchReview[index-1],3);
  $("next-video").onclick = () => switchProject(batchReview[index+1],3);
}
let batchRunning = false;
const batchStageLabels = {queued:"等待渲染",speech:"合成旁白",frames:"绘制分镜",assemble:"合成音画",check:"检查成片"};

function templateProduction(template = state.templateSnapshot?.id===state.templateId ? state.templateSnapshot : findTemplate(state.templateId)) {
  const settings = JSON.parse(template?.production || "{}");
  return {layout:"auto",motion:"speech",variables:[],visualPattern:"",...settings,columns:{...defaultSubmissionColumns,...settings.columns}};
}

function productionSlide(item,settings,changeTemplate = false) {
  const configured = settings.layout!=="auto";
  return {...item,centered:item.centered ?? !!settings.centered,
    plan:changeTemplate && configured || !item.plan
      ? {layout:settings.layout,cues:[],...(configured && {manualLayout:true})}
      : item.plan,
    autoFallback:!configured && (item.autoFallback ?? !item.plan)
  };
}

async function productionRequest(operation,body,format,signal,modelId) {
  const response = await fetch(lessonURL("/api/production/"+operation),{
    method:"POST",body,signal,
    ...(modelId && {headers:{"X-Template-Model":modelId}}),
    ...(format==="workbook" && {headers:{"Content-Type":"application/json"}})
  });
  if (!response.ok) {
    const error = await response.json().catch(()=>null);
    throw new Error(error?.error || "处理失败，请重新登录或重试。");
  }
  return format==="workbook" ? response.blob() : response.json();
}

function splitNarration(text) {
  return text.trim().split(/\r?\n(?:[^\S\r\n]*\r?\n)+/).map(part=>part.trim());
}

let activeTool = null;
function markSection(id) {
  for (const button of $("workbench-tools").querySelectorAll("button")) {
    if (button.id===id) button.setAttribute("aria-current","page");
    else button.removeAttribute("aria-current");
  }
}
function showToolPage(page) {
  const editor = $("editor-view");
  activeTool = {page, scroll:window.scrollY, trigger:document.activeElement};
  editor.querySelectorAll("video,audio").forEach(media=>media.pause());
  markSection(page.id==="models" ? "open-models" : page.querySelector("#shared-list") ? "shared-work" : page.querySelector("#batch-items") ? "open-batch" : "studio-home");
  editor.hidden = true;
  page.hidden = false;
  const heading = page.querySelector("h2");
  heading.tabIndex = -1;
  heading.focus({preventScroll:true});
  window.scrollTo(0,0);
}

function returnToEditor() {
  if (!activeTool) return;
  const {page,scroll,trigger} = activeTool;
  activeTool = null;
  page.dispatchEvent(new Event("leave"));
  if (page.id==="models") page.hidden = true;
  else page.remove();
  markSection("studio-home");
  $("editor-view").hidden = false;
  trigger?.focus({preventScroll:true});
  window.scrollTo(0,scroll);
}

function productionPage(label,content) {
  const page = document.createElement("section");
  page.className = "panel tool-page";
  page.setAttribute("aria-label",label);
  page.innerHTML = '<div class="split"><h2>'+esc(label)+'</h2><button type="button">返回工作台</button></div>'+content;
  page.querySelector("button").onclick = returnToEditor;
  document.querySelector("main").append(page);
  showToolPage(page);
  return page;
}

async function openSharedWork(){
  if (state.busy || switching || activeTool?.page.querySelector("#shared-list")) return;
  returnToEditor();
  const page=productionPage("生成记录",'<div class="split shared-head"><span class="hint" id="shared-count" role="status">正在读取服务器…</span><div class="split"><input type="search" placeholder="搜索视频名称" aria-label="搜索视频名称" id="shared-query"><button id="shared-refresh">刷新</button></div></div><div id="shared-list"></div>');
  const list=$("shared-list"),query=$("shared-query"),status=$("shared-count"),reload=$("shared-refresh");
  function paint(){
    const items=projectList.filter(item=>item.title.toLowerCase().includes(query.value.trim().toLowerCase()));
    status.textContent="共 "+items.length+" 条 · user 账号下的生成记录可共同编辑";
    list.replaceChildren();
    if(!items.length) list.textContent=query.value?"没有匹配的生成记录":"还没有生成记录";
    for(const item of items){
      const row=document.createElement("button");
      const title=document.createElement("strong"),date=document.createElement("span");
      title.textContent=item.title;
      date.textContent=new Date(item.updated_at.replace(" ","T")+"Z").toLocaleString("zh-CN",{hour12:false})+"  ·  打开 ›";
      row.append(title,date);
      row.onclick=()=>{returnToEditor();switchProject(item.id);};
      list.append(row);
    }
  }
  async function sync(){
    if(reload.disabled)return;
    reload.disabled=true;
    try{
      await saveProject();
      const [works,styles]=await Promise.all([api("/api/projects"),api("/api/templates")]);
      if(!page.isConnected)return;
      projectList=works;templates=styles;listProjects();paint();
    }catch(error){status.textContent=error.message;}
    finally{reload.disabled=false;}
  }
  query.oninput=()=>{if(!reload.disabled)paint();};
  reload.onclick=sync;
  const timer=setInterval(()=>{if(!document.hidden && !list.contains(document.activeElement))sync();},10000);
  page.addEventListener("leave",()=>clearInterval(timer),{once:true});
  await sync();
}

function editPersonalTemplate() {
  const base = findTemplate(state.templateId) || paperTemplate();
  const settings = templateProduction(base);
  const fields = {video:"视频名称列",title:"画面标题列",visual:"画面文字列",script:"旁白列",image:"图片列"};
  const toolPage = productionPage("模板编辑器",'<form id="personal-template-form">'+
    '<label>模板名称<input name="name" required maxlength="30" value="'+esc(base.personal ? base.name : "")+'"></label>'+
    '<div class="fields">'+Object.entries({bg:"背景色",ink:"文字色",accent:"强调色"}).map(([key,label])=>
      '<label>'+label+'<input name="'+key+'" type="color" value="'+esc(base[key])+'"></label>').join("")+'</div>'+
    '<div class="fields">'+Object.entries(fields).map(([key,label])=>
      '<label>'+label+'<input name="column_'+key+'" maxlength="24" required value="'+esc(settings.columns[key])+'"></label>').join("")+
    '<label>默认版式<select name="layout"><option value="auto">自动</option>'+Object.entries(layouts).map(([key,label])=>
      '<option value="'+key+'">'+label+'</option>').join("")+'</select></label>'+
    '<label>默认动画<select name="motion"><option value="speech">跟随旁白</option><option value="static">静态画面</option></select></label>'+
    '<label class="check"><input type="checkbox" name="centered"> 默认居中</label>'+
    '<label class="check"><input type="checkbox" name="requiredImage"> Excel 投稿要求每页有图</label></div>'+
    '<label>附加字段<input name="variables" maxlength="150" value="'+esc(settings.variables.join("，"))+'" placeholder="例如：地点，时间"></label>'+
    '<label>画面文案规则<input name="visualPattern" maxlength="128" value="'+esc(settings.visualPattern)+'" placeholder="例如：{{地点}} · {{时间}}"></label>'+
    '<p class="hint">表格的画面文字留空时，用规则和附加字段生成文案。</p>'+
    '<p class="notice" role="status"></p><div class="actions"><button class="primary">保存并应用模板</button></div></form>');
  const form = toolPage.querySelector("form#personal-template-form");
  const layoutEditor = mountLayoutEditor(form,settings);
  form.elements.layout.value = settings.layout;
  form.elements.motion.value = settings.motion;
  form.elements.centered.checked = !!settings.centered;
  form.elements.requiredImage.checked = !!settings.imageRequired;
  let saveAsCopy=false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (layoutEditor.uploading()) return;
    const values = new FormData(form);
    const button = form.querySelector("button.primary");
    button.disabled = true;
    try {
      const template = await api("/api/templates/personal"+(base.personal && !saveAsCopy && !layoutEditor.imported() ? "/"+base.id : ""),"POST",{
        version:base.version,name:values.get("name"),bg:values.get("bg"),ink:values.get("ink"),accent:values.get("accent"),
        production:{
          ...layoutEditor.font(),canvas:layoutEditor.value(),columns:Object.fromEntries(Object.keys(fields).map(key=>[key,values.get("column_"+key)])),
          layout:values.get("layout"),motion:values.get("motion"),
          centered:values.has("centered"),imageRequired:values.has("requiredImage"),
          variables:values.get("variables"),visualPattern:values.get("visualPattern")
        }
      });
      templates = [...templates.filter(item=>item.id!==template.id),template];
      if (!toolPage.isConnected) return;
      state.templateId = template.id;
      Object.assign(state,layoutEditor.font());
      state.templateSnapshot = freezeTemplate(template);
      state.motion = null;
      if (state.slides?.length) state.slides = state.slides.map(page=>productionSlide(page,templateProduction(template),true));
      invalidate(state.slides?.length ? 3 : 2);
      returnToEditor();
      show(0);
    } catch (error) {
      form.querySelector("[role=status]").textContent = error.message;
      if (sharedWorkspace && base.personal && error.status===409) {
        saveAsCopy=true;
        button.textContent="另存为新模板";
      }
    }
    finally { button.disabled = false; }
  };
}

async function readSubmission(rows,settings,imageFiles,scriptFiles) {
  const [header=[],...body] = rows;
  const columns = header.map(value=>value.trim());
  const names = settings.columns;
  const errors = [];
  for (const key of ["video","title","visual"]) {
    if (columns.filter(column=>column===names[key]).length!==1) errors.push("表头需要且只能有一列「"+names[key]+"」。");
  }
  for (const key of ["script","image"]) {
    if (columns.filter(column=>column===names[key]).length>1) errors.push("表头有重复列「"+names[key]+"」。");
  }
  for (const name of settings.variables) {
    if (columns.filter(column=>column===name).length!==1) errors.push("表头需要且只能有一列「"+name+"」。");
  }
  if (errors.length) return {errors,videos:[]};
  const filesByName = files => new Map(files.map(file=>[file.name.normalize("NFC"),file]));
  const imageMap = filesByName(imageFiles);
  const scriptMap = filesByName(scriptFiles);
  if (imageMap.size!==imageFiles.length || scriptMap.size!==scriptFiles.length) {
    return {errors:["同一类型的附件里有同名文件。请重命名后再上传。"],videos:[]};
  }
  const groups = new Map();
  body.forEach((row,index)=>{
    if (!row.some(cell=>cell.trim())) return;
    const cell = key => (row[columns.indexOf(names[key])] || "").trim();
    const line = index+2;
    const video = cell("video").normalize("NFC");
    const title = cell("title");
    const variables = Object.fromEntries(settings.variables.map(name=>[name,(row[columns.indexOf(name)] || "").trim()]));
    const visual = cell("visual") || settings.visualPattern.replace(/\{\{([^{}]+)\}\}/g,(_,field)=>{
      const name = field.trim();
      if (!variables[name]) errors.push("第 "+line+" 行「"+name+"」用于生成画面文字，需要填写。");
      return variables[name] || "";
    }).trim();
    const script = cell("script");
    const imageName = cell("image").normalize("NFC");
    for (const [key,value,max] of [["video",video,100],["title",title,64],["visual",visual,128]]) {
      if (!value || value.length>max) errors.push("第 "+line+" 行「"+names[key]+"」需要填写 1 至 "+max+" 字。");
    }
    if (settings.imageRequired && !imageName) errors.push("第 "+line+" 行需填写图片文件名。");
    if (imageName && !imageMap.has(imageName)) errors.push("第 "+line+" 行找不到图片「"+imageName+"」。");
    if (!groups.has(video)) groups.set(video,[]);
    groups.get(video).push({title,visual,script,imageName,line,...(settings.variables.length && {variables})});
  });
  if (!groups.size) errors.push("请在表头下填写至少一个分镜。");
  if (groups.size>30) errors.push("一次最多导入 30 条视频。");
  for (const [name,slides] of groups) {
    const scriptFile = scriptMap.get(name+".txt");
    if (scriptFile) {
      if (scriptFile.size>500_000) {
        errors.push("「"+name+".txt」超过 500 KB。");
        continue;
      }
      const paragraphs = splitNarration(await scriptFile.text());
      if (paragraphs.length!==slides.length || paragraphs.some(part=>!part)) {
        errors.push("「"+name+".txt」需要按空行分成 "+slides.length+" 段，每页一段。");
      } else {
        slides.forEach((slide,index)=>{ slide.script ||= paragraphs[index]; });
      }
    }
    for (const slide of slides) {
      if (!slide.script || slide.script.length>12000) errors.push("第 "+slide.line+" 行需要 1 至 12000 字旁白，可填表格或附同名 TXT。");
    }
    if (slides.reduce((sum,slide)=>sum+slide.script.length,0)>75000) errors.push("「"+name+"」的旁白合计超过 75000 字。");
  }
  return {errors,videos:[...groups].map(([title,pages])=>({title,pages})),imageMap};
}

function submissionFileKind(file) {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  if (extension==="xlsx") return "table";
  if (["png","jpg","jpeg"].includes(extension)) return "images";
  if (extension==="txt") return "scripts";
  return null;
}

function bindSubmissionDrop(target,receive,canDrop=()=>true) {
  let dragDepth = 0;
  const fileDrag = event => Array.from(event.dataTransfer?.types || []).includes("Files");
  target.addEventListener("dragenter",event=>{
    if (!fileDrag(event)) return;
    event.preventDefault();
    dragDepth++;
    if (canDrop()) target.classList.add("is-file-drag");
  });
  target.addEventListener("dragover",event=>{
    if (!fileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canDrop() ? "copy" : "none";
  });
  target.addEventListener("dragleave",()=>{
    dragDepth = Math.max(0,dragDepth-1);
    if (!dragDepth) target.classList.remove("is-file-drag");
  });
  target.addEventListener("drop",event=>{
    if (!fileDrag(event)) return;
    event.preventDefault();
    dragDepth = 0;
    target.classList.remove("is-file-drag");
    if (canDrop()) receive([...event.dataTransfer.files],event);
  });
}

function openSubmission(initialFiles=[],fromBatch=false) {
  const choices = [...scenes,...templates.filter(template=>template.kind!=="video"),bareTemplate];
  let template = findTemplate(state.templateId) || findTemplate("editorial") || bareTemplate;
  let settings = templateProduction(template);
  const toolPage = productionPage("导入结构化稿件",'<form id="submission-form">'+
    '<label>导入使用的画面模板<select id="import-style">'+choices.map(item=>'<option value="'+esc(item.id)+'"'+(item.id===template.id?' selected':'')+'>'+esc(item.name)+'</option>').join("")+'</select></label>'+
    '<button id="submission-template" type="button">下载此模板的 Excel 表头</button>'+
    '<button id="submission-drop" type="button"><strong>拖入文件，或点击选择</strong>'+
    '<span>一个 Excel（.xlsx），可一并拖入图片（PNG、JPG）和旁白（TXT）</span></button>'+
    '<input id="submission-files" type="file" multiple accept=".xlsx,.png,.jpg,.jpeg,.txt" hidden>'+
    '<ul id="submission-staged" aria-label="待导入文件" aria-live="polite"></ul>'+
    '<p class="hint">表中可直接填旁白。也可上传与视频同名的 UTF-8 TXT，按空行分段，一页对应一段。</p>'+
    '<button class="primary" id="check-submission" disabled>校验稿件</button></form>'+
    '<p id="submission-status" role="status" class="notice"></p><ul id="submission-errors"></ul>'+
    '<button class="primary" id="load-submission" hidden></button>');
  const form = toolPage.querySelector("#submission-form");
  const status = toolPage.querySelector("#submission-status");
  const errorList = toolPage.querySelector("#submission-errors");
  const load = toolPage.querySelector("#load-submission");
  const drop = toolPage.querySelector("#submission-drop");
  const picker = toolPage.querySelector("#submission-files");
  const stagedList = toolPage.querySelector("#submission-staged");
  const check = toolPage.querySelector("#check-submission");
  const controller = new AbortController();
  toolPage.addEventListener("leave",()=>controller.abort());
  let verified;
  let imported;
  let selection = 0;
  let checking = false;
  if (fromBatch) {
    markSection("open-batch");
    const back = toolPage.querySelector("button");
    back.textContent = "返回批量任务";
    back.onclick = () => { returnToEditor(); openBatch(); };
  }
  $("import-style").onchange = event=>{
    template = findTemplate(event.target.value);
    settings = templateProduction(template);
    changed();
  };
  const files = {table:new Map(),images:new Map(),scripts:new Map()};
  function drawFiles() {
    stagedList.replaceChildren();
    const labels = {table:"Excel",images:"图片",scripts:"旁白"};
    for (const [kind,group] of Object.entries(files)) {
      for (const [name,file] of group) {
        const row = document.createElement("li");
        const summary = document.createElement("span");
        const remove = document.createElement("button");
        summary.textContent = labels[kind]+" · "+file.name;
        remove.type = "button";
        remove.textContent = "移除";
        remove.setAttribute("aria-label","移除 "+file.name);
        remove.onclick = () => {
          group.delete(name);
          changed();
          drop.focus();
        };
        row.append(summary,remove);
        stagedList.append(row);
      }
    }
    check.disabled = checking || !files.table.size;
  }
  function changed() {
    selection++;
    verified = imported = null;
    load.hidden = true;
    errorList.replaceChildren();
    status.textContent = "";
    drawFiles();
  }
  function addFiles(incoming) {
    const workbooks = incoming.filter(file=>submissionFileKind(file)==="table");
    const rejected = incoming.filter(file=>!submissionFileKind(file)).map(file=>file.name);
    let added = false;
    for (const file of incoming) {
      const kind = submissionFileKind(file);
      if (!kind || kind==="table" && workbooks.length>1) continue;
      if (kind==="table") files.table.clear();
      files[kind].set(file.name.normalize("NFC"),file);
      added = true;
    }
    if (added) changed();
    const messages = [];
    if (workbooks.length>1) messages.push("一次只能导入一个 Excel，请单独拖入要使用的工作簿。");
    if (rejected.length) messages.push("不支持 "+rejected.join("、")+"，请使用 XLSX、PNG、JPG 或 TXT。");
    if (messages.length) status.textContent = messages.join(" ");
  }
  drop.onclick = () => picker.click();
  picker.onchange = () => {
    addFiles([...picker.files]);
    picker.value = "";
  };
  bindSubmissionDrop(toolPage,addFiles,()=>!form.inert);
  addFiles(initialFiles);
  toolPage.querySelector("#submission-template").onclick = async () => {
    try {
      const workbook = await productionRequest("workbook-template",JSON.stringify(settings),"workbook",controller.signal);
      const url = URL.createObjectURL(workbook);
      const link = document.createElement("a");
      link.href = url;
      link.download = "视频投稿模板.xlsx";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch (error) { status.textContent = error.message; }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const file = files.table.values().next().value;
    if (!file || checking) return;
    const selected = selection;
    checking = check.disabled = true;
    load.hidden = true;
    errorList.replaceChildren();
    status.textContent = "正在读取工作簿…";
    try {
      const rows = await productionRequest("workbook",file,null,controller.signal);
      if (selected!==selection) return;
      const result = await readSubmission(rows,settings,[...files.images.values()],[...files.scripts.values()]);
      if (selected!==selection) return;
      verified = result;
      for (const error of verified.errors.slice(0,24)) {
        const item = document.createElement("li");
        item.textContent = error;
        errorList.append(item);
      }
      status.textContent = verified.errors.length ? "发现 "+verified.errors.length+" 处问题，请修改稿件后重新校验。"
        : "校验通过，共 "+verified.videos.length+" 条视频、"+verified.videos.reduce((sum,item)=>sum+item.pages.length,0)+" 页。";
      load.hidden = !!verified.errors.length;
      load.textContent = verified.videos.length===1 ? "打开审核" : "保存到批量任务";
    } catch (error) { if (selected===selection) status.textContent = error.message; }
    finally {
      checking = false;
      check.disabled = !files.table.size;
    }
  };
  load.onclick = async () => {
    if (!verified) return;
    const {videos,imageMap} = verified;
    load.disabled = true;
    form.inert = true;
    try {
      if (!imported) {
        const images = new Map();
        for (const name of new Set(videos.flatMap(video=>video.pages.map(page=>page.imageName)).filter(Boolean))) {
          status.textContent = "正在上传 "+name+"…";
          const {id} = await productionRequest("image",imageMap.get(name),null,controller.signal);
          images.set(name,id);
        }
        imported = videos.map(({title,pages})=>{
          const draft = pages.map(({imageName,line,...page})=>({...page,...(imageName && {image:images.get(imageName)})}));
          const slides = draft.map(page=>productionSlide(page,settings));
          return {id:crypto.randomUUID(),title,content:{
            workflowVersion:2,source:draft.map(page=>page.script).join("\n\n"),draft,slides,
            templateId:template.id,templateSnapshot:freezeTemplate(template),fontId:settings.fontId,fontName:settings.fontName,motion:settings.motion,page:0,step:3,reached:3,
            draftModel:state.draftModel,videoPrompt:state.videoPrompt
          }};
        });
      }
      for (const item of imported) {
        status.textContent = "正在保存「"+item.title+"」…";
        if (!item.saved) {
          await api("/api/projects/"+item.id,"PUT",{title:item.title,content:item.content,revision:0},false,controller.signal)
            .catch(error=>{ if (error.status!==409) throw error; });
          item.saved = true;
        }
        if (imported.length>1) await api("/api/production/batch/"+item.id,"PUT",{status:"queued"},false,controller.signal);
      }
      projectList = await api("/api/projects");
      const single = imported.length===1;
      returnToEditor();
      if (single) await switchProject(imported[0].id);
      else { batchReview = []; batchView = null; batchSelection.clear(); imported.forEach(item=>batchSelection.add(item.id)); openBatch(); }
    } catch (error) { status.textContent = error.message; }
    finally { load.disabled = false; form.inert = false; }
  };
}

function openBatch() {
  const modelChoices = models.filter(model=>modelKind(model)==="draft");
  const toolPage = productionPage("批量任务",'<p class="hint">关闭网页后继续生成。网络或渲染异常会自动重试，最多两次。</p><div class="queue-summary"><div id="queue-info"></div><button id="batch-report" disabled>导出质检报告</button></div>'+
    '<button type="button" id="import-batch">＋ 导入 Excel 和素材，也可直接拖入文件</button>'+
    '<label>AI 模型<select id="batch-model"><option value="">默认 AI 模型</option>'+
    modelChoices.map(model=>'<option value="'+esc(model.id)+'">'+esc(model.name)+'</option>').join("")+'</select></label>'+
    '<div class="split batch-filter"><div id="batch-tabs"></div><input id="batch-query" type="search" aria-label="搜索视频名称" placeholder="搜索视频名称"></div>'+
    '<details class="batch-prompt"><summary>统一生成要求（可选）</summary><textarea rows="2" maxlength="2000" id="batch-direction" aria-label="统一生成要求" placeholder="例如，重点数字逐步出现，每页只讲一个概念。仅用于未完成的分镜，留空沿用各项目提示词。"></textarea></details>'+
    '<div class="batch-selection"><div class="selection-info"><label><input type="checkbox" id="batch-all" disabled>全选当前结果</label><strong id="batch-selected" aria-live="polite">已选 0 条</strong><button id="batch-clear" disabled>清空选择</button></div>'+
    '<div class="split batch-actions"><button class="primary" id="start-batch" disabled>批量生成</button>'+
    '<button id="batch-review" disabled>连续审核</button><button id="batch-redo" hidden></button><button id="batch-retry" hidden></button><button id="batch-zip" disabled>下载 ZIP</button><button id="cancel-zip" hidden>取消打包</button><button id="batch-delete" disabled>批量删除</button><button id="withdraw-batch" hidden>撤回排队</button><button id="pause-batch" hidden>暂停后续</button></div></div>'+
    '<section id="delete-panel" hidden aria-label="确认批量删除"><strong id="delete-question"></strong><ol id="delete-titles"></ol>'+
    '<div class="split"><span class="hint">删除后，只有管理端能查看任务、原稿和历史成片。运行中的任务会跳过。</span><div class="split"><button id="delete-cancel">取消</button><button id="delete-confirm">确认删除</button></div></div></section>'+
    '<p id="zip-status" class="hint" role="status"></p><p id="batch-status" role="status" class="notice"></p><div id="batch-items"></div>');
  const importFiles = files => {
    returnToEditor();
    openSubmission(files,true);
  };
  $("import-batch").onclick = () => importFiles([]);
  bindSubmissionDrop(toolPage,importFiles,()=>true);
  const start = toolPage.querySelector("#start-batch");

  const pause = toolPage.querySelector("#pause-batch"), withdraw = $("withdraw-batch");
  const waiting = item=>["waiting","retry","paused"].includes(item.queue);
  const status = toolPage.querySelector("#batch-status");
  const list = toolPage.querySelector("#batch-items");
  const model = toolPage.querySelector("#batch-model");
  model.value = modelChoices.some(choice=>choice.id===state.draftModel) ? state.draftModel : "";
  let items = [];
  const ready = item => item.pages>0 && item.designedPages===item.pages;
  let filter = "all";
  const query = $("batch-query"), tabs = $("batch-tabs");
  const categories = {all:"全部",selected:"已选",pending:"待生成",review:"待审核",running:"处理中",done:"已有成片",failed:"失败",issues:"需关注"};
  const stage = item => item.queue ? "running" : item.status==="failed" ? "failed"
    : !ready(item) ? "pending" : item.status==="done" ? "done" : "review";
  const matches = (item,key)=>key==="all" || (key==="selected" ? batchSelection.has(item.id) : key==="issues" ? problems(item).length>0 : stage(item)===key);
  const visibleItems = () => items.filter(item=>matches(item,filter) &&
    item.title.toLowerCase().includes(query.value.trim().toLowerCase()));
  const selected = batchSelection;
  const all = $("batch-all"), summary = $("batch-selected"), clear = $("batch-clear");
  const zip = $("batch-zip"), redo = $("batch-redo"), retry = $("batch-retry");
  const zipStatus = $("zip-status"), cancelZip = $("cancel-zip");
  const direction = $("batch-direction");
  const review = $("batch-review");
  const remove = $("batch-delete"), panel = $("delete-panel"), confirmDelete = $("delete-confirm");
  const removable = item=>!item.queue && item.status!=="running";
  let deleting = false;
  remove.onclick = ()=>{
    const targets = chosen().filter(removable);
    if (!targets.length || deleting || batchRunning) return;
    $("delete-question").textContent = "确定删除以下 "+targets.length+" 条批量任务？";
    $("delete-titles").innerHTML = targets.map(item=>"<li>"+esc(item.title)+"</li>").join("");
    panel.hidden = false;
    panel.scrollIntoView({block:"center"});
    $("delete-cancel").focus({preventScroll:true});
    confirmDelete.onclick = async ()=>{
      if (deleting || batchRunning || state.busy || switching || panel.hidden) return;
      deleting = true;
      toolPage.inert = true;
      try {
        await saveProject();
        const {removed} = await api("/api/production/batch","DELETE",{ids:targets.map(item=>item.id)});
        const deleted = new Set(removed);
        for (const id of deleted) selected.delete(id);
        items = items.filter(item=>!deleted.has(item.id));
        projectList = projectList.filter(item=>!deleted.has(item.id));
        batchReview = batchReview.filter(id=>!deleted.has(id));
        if (deleted.has(project.id)) await switchProject(null);
        else listProjects();
        if (filter==="selected" && !selected.size) filter="all";
        const skipped = targets.length-deleted.size;
        status.textContent = "已删除 "+deleted.size+" 条批量任务。"+(skipped ? "另有 "+skipped+" 条正在运行或已移除。" : "");
        panel.hidden = true;
      } catch (error) {
        status.textContent = "删除失败："+error.message;
      } finally {
        deleting = false;
        panel.hidden = true;
        toolPage.inert = false;
        paint();
        if (toolPage.isConnected) await refreshBatch();
      }
    };
  };
  $("delete-cancel").onclick = ()=>{panel.hidden = true; remove.focus();};
  if (batchView) {
    filter = batchView.filter;
    query.value = batchView.query;
    direction.value = batchView.prompt;
    if (modelChoices.some(entry=>entry.id===batchView.model)) model.value = batchView.model;
    if (direction.value) direction.parentElement.open = true;
  }
  let packing = null;
  const chosen = () => items.filter(item=>selected.has(item.id));
  const canRender = item=>!item.queue && item.status!=="done";
  const canRedo = item=>item.status==="done";
  const failed = item=>item.status==="failed";
  const downloadable = item=>!!item.videoId;
  function selectionControls() {
    const visible = visibleItems(), picked = chosen();
    const count = visible.filter(item=>selected.has(item.id)).length;
    all.checked = count>0 && count===visible.length;
    all.indeterminate = count>0 && count<visible.length;
    all.disabled = !visible.length;
    summary.textContent = "已选 "+picked.length+" 条"+(picked.length>count ? "（含筛选外 "+(picked.length-count)+" 条）" : "");
    const removableCount = picked.filter(removable).length;
    remove.textContent = "批量删除 ("+removableCount+")";
    remove.disabled = !removableCount || batchRunning || !!packing || deleting || state.busy || switching;
    clear.disabled = !picked.length;
    const waitingCount = picked.filter(waiting).length;
    withdraw.hidden = !waitingCount;
    withdraw.disabled = batchRunning;
    withdraw.textContent = "撤回排队 ("+waitingCount+")";
    review.disabled = !picked.some(item=>!item.queue) || batchRunning || state.busy || switching;
    review.textContent = "连续审核 ("+picked.filter(item=>!item.queue).length+")";
    const selectedTab = tabs.querySelector('[data-filter="selected"]');
    if (selectedTab) selectedTab.textContent = "已选 "+picked.length;
    for (const [button,text,test] of [
      [start,"批量生成",canRender],
      [redo,"重新生成",canRedo],[retry,"重试失败",failed],[zip,"下载 ZIP",downloadable]
    ]) {
      const n = picked.filter(test).length;
      button.textContent = text+" ("+n+")";
      button.disabled = !n || (button===zip ? !!packing : batchRunning);
      if (button===redo || button===retry) button.hidden = !n;
    }
    model.disabled = direction.disabled = batchRunning;
    updateSummary();
    for (const box of list.querySelectorAll("[data-select]")) box.checked = selected.has(box.dataset.select);
  }
  all.onchange = ()=>{
    panel.hidden = true;
    for (const item of visibleItems()) {
      if (all.checked) selected.add(item.id);
      else selected.delete(item.id);
    }
    if (filter==="selected") paint(); else selectionControls();
  };
  clear.onclick = ()=>{ panel.hidden = true; selected.clear(); if (filter==="selected") filter="all"; paint(); };
  list.onchange = event=>{
    const box = event.target;
    if (!box.dataset.select) return;
    panel.hidden = true;
    if (box.checked) selected.add(box.dataset.select);
    else selected.delete(box.dataset.select);
    if (filter==="selected") paint(); else selectionControls();
  };
  cancelZip.onclick = ()=>packing?.abort();
  zip.onclick = async ()=>{
    const videos = chosen().filter(downloadable);
    if (packing || !videos.length) return;
    packing = new AbortController();
    const {signal} = packing;
    cancelZip.hidden = false;
    selectionControls();
    try {
      const blob = await packBatchVideos(videos,item=>api(batchVideoURL(item),"GET",null,true,signal),
        (i,title)=>{zipStatus.textContent = "正在打包 "+i+" / "+videos.length+" · "+title;},signal);
      signal.throwIfAborted();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "批量成片-"+videos.length+"条.zip";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      zipStatus.textContent = "已打包 "+videos.length+" 条成片。";
    } catch(error) {
      zipStatus.textContent = signal.aborted ? "已取消打包。" : "打包失败："+error.message;
    } finally {
      packing = null;
      cancelZip.hidden = true;
      if (toolPage.isConnected) selectionControls();
    }
  };
  query.oninput = ()=>{panel.hidden=true;paint();};
  tabs.onclick = event=>{
    if (!event.target.dataset.filter) return;
    panel.hidden=true;
    filter = event.target.dataset.filter;
    paint();
  };
  function paint() {
    if (!toolPage.isConnected) return;
    tabs.innerHTML = Object.entries(categories).map(([key,title])=>'<button data-filter="'+key+'" aria-pressed="'+(filter===key)+'">'+title+' '+(key==="all"?items.length:items.filter(item=>matches(item,key)).length)+'</button>').join("");
    const visible = visibleItems();
    selectionControls();
    const playing = list.querySelector("video");
    const playingId = playing?.closest(".batch-task").dataset.batchRow;
    const expanded = [...list.querySelectorAll("details[open]")].map(d=>d.closest(".batch-task").dataset.batchRow);
    list.innerHTML = visible.length ? visible.map(item=>{
      const active = item.queue==="active";
      const label = stageLabel(item);
      return '<section class="ruled batch-task" data-stage="'+stage(item)+'" data-batch-row="'+esc(item.id)+'"><div class="split"><div>'+
        '<div class="batch-title"><input type="checkbox" aria-label="选择 '+esc(item.title)+'" data-select="'+esc(item.id)+'"'+(selected.has(item.id)?' checked':'')+'><div><strong>'+esc(item.title)+'</strong><p class="hint">分镜 '+esc((item.designedPages || 0)+" / "+(item.pages || 0))+' 页 <span class="task-label">'+esc(label)+'</span></p></div></div></div>'+
        '<div class="split"><button type="button" data-open="'+esc(item.id)+'"'+(item.queue?" disabled":"")+'>编辑与审核</button>'+
        '<button type="button" data-render="'+esc(item.id)+'"'+(batchRunning || item.queue ? " disabled" : "")+'>'+
        (item.videoId ? "重新生成" : "生成视频")+'</button></div></div>'+
        (item.error ? '<p class="notice">'+esc(item.error.replace("请先在模型接口设置中添加出稿模型。","请先在「AI 模型」中添加配置。").replaceAll("出稿模型","AI 模型"))+'</p>' : "")+
        reportRow(item)+
        (active ? '<div class="batch-progress"><progress aria-label="生成进度" '+(item.progress?.total ? 'max="'+Number(item.progress.total)+'" value="'+Number(item.progress.done)+'"' : "")+'></progress></div>' : "")+
        (item.videoId ? '<div class="split media-links"><button type="button" data-play="'+esc(item.id)+'" aria-expanded="false">播放成片</button>'+
          '<a class="download" href="'+esc(lessonURL(batchVideoURL(item)))+'" download="'+esc(item.title)+'.mp4">下载 MP4</a></div>' : "")+'</section>';
    }).join("") : items.length ? '<p class="hint">当前筛选下没有视频。</p>' : '<p class="hint">导入包含多条视频的 Excel 后，任务会出现在这里。</p>';
    for (const row of list.querySelectorAll(".batch-task")) {
      if (playing && row.dataset.batchRow===playingId) {
        row.append(playing);
        row.querySelector("[data-play]").textContent = "收起成片";
      }
      if (expanded.includes(row.dataset.batchRow)) row.querySelector("details")?.setAttribute("open","");
    }
  }
  function reviewFrom(id) {
    if (items.some(item=>item.id===id && item.queue)) return;
    batchReview = selected.has(id) ? chosen().filter(item=>!item.queue).map(item=>item.id) : [];
    returnToEditor();
    switchProject(id,3);
  }
  review.onclick = () => reviewFrom(chosen().find(item=>!item.queue).id);
  list.onclick = async event => {
    const recheck = event.target.dataset.recheck;
    if (recheck) {
      event.target.disabled=true;
      status.textContent="正在复核稿件与分镜…";
      try {
        await api("/api/production/batch","POST",{action:"recheck",ids:[recheck],modelId:model.value || null});
        status.textContent="内容复核完成。";
        await refreshBatch();
      } catch(error) { status.textContent=error.message; }
      finally {event.target.disabled=false;}
      return;
    }
    const play = event.target.dataset.play;
    if (play) {
      const row = event.target.closest(".batch-task");
      const player = row.querySelector("video");
      if (player) player.remove();
      else {
        list.querySelectorAll("video").forEach(video=>video.pause());
        const video = document.createElement("video");
        video.src = lessonURL(batchVideoURL(items.find(item=>item.id===play)));
        video.controls = video.playsInline = true;
        row.append(video);
        video.play().catch(()=>{});
      }
      event.target.textContent = player ? "播放成片" : "收起成片";
      event.target.setAttribute("aria-expanded",String(!player));
      return;
    }
    const id = event.target.dataset.open;
    const render = event.target.dataset.render;
    if (id) reviewFrom(id);
    if (render) run([render],"render",true);
  };
  let loading = false;
  const queueInfo = $("queue-info"), downloadReport = $("batch-report");
  function problems(item) {
    const q = item.report;
    return [item.error,...(q?.warnings || []),...(q?.modelReview?.findings || []).map(f=>"第 "+f.page+" 页 · "+f.message),
      q?.reviewError && "复核未完成 · "+q.reviewError].filter(Boolean);
  }
  function reportRow(item) {
    if (!item.report || item.queue) return "";
    const notes = problems(item);
    const seconds = item.report.duration;
    const label = item.report.checked ? "音画通过" : "音画未验证";
    return '<details class="qa-row"><summary>'+label+(seconds?" · "+seconds+" 秒":"")+
      (notes.length ? " · "+notes.length+" 项需复核" : item.report.modelReview?" · 内容复核通过":"")+
      '</summary><p>'+esc(notes.join(" / ") || "未发现异常。")+'</p>'+(item.report.reviewError && !item.queue ? '<button data-recheck="'+esc(item.id)+'">仅重试内容复核</button>' : '')+'</details>';
  }
  downloadReport.onclick = ()=>{
    const data = selected.size ? chosen() : visibleItems();
    const records = [["视频","状态","页数","尝试次数","音画检查","时长（秒）","模型复核","问题与提示"],
      ...data.map(item=>[item.title,stageLabel(item),item.pages,(item.tries || 0)+(item.status==="failed" || !item.started ? 0 : 1),
        item.report?.checked?"通过":"未验证",item.report?.duration || "",item.report?.modelReview?"已复核":"未复核",problems(item).join(" / ")])];
    const csv = records.map(row=>row.map(val=>'"'+String(val??"").replace(/^([=+@\-\t\r])/,"'$1").replaceAll('"','""')+'"').join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff",csv],{type:"text/csv;charset=utf-8"}));
    link.download = "视频质检报告.csv";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  };
  function stageLabel(item) {
    if (item.queue==="active") {
      const progress = item.progress;
      return item.detail==="渲染中" ? (batchStageLabels[progress?.stage] || item.detail)+
        (progress?.total>1 ? " "+progress.done+" / "+progress.total : "") : item.detail;
    }
    if (item.queue==="retry") return "等待重试 · "+item.tries+" / 2";
    return ({waiting:"排队中",paused:"已暂停",retry:"等待重试",active:"处理中"})[item.queue] ||
      ({done:"已有成片",failed:"失败",running:"待恢复"})[item.status] || (ready(item)?"可审核":"待生成");
  }
  function updateSummary() {
    const queued = items.filter(i=>i.queue);
    const samples = items.filter(i=>i.elapsed && i.status==="done");
    const perPage = samples.length ? samples.reduce((n,i)=>n+i.elapsed,0)/Math.max(1,samples.reduce((n,i)=>n+i.pages,0)) : 20000;
    const left = queued.reduce((n,i)=>n+Math.max(1000,i.pages*perPage-(i.queue==="active"?Date.now()-i.started:0)),0);
    const issues = items.filter(item=>problems(item).length).length;
    const eta = !queued.length ? "暂无排队任务" : queued.some(i=>i.queue==="paused")?"后续已暂停":
      "预计还需 "+Math.ceil(left/60000)+" 分钟"+(samples.length?"":"（粗估）");
    queueInfo.innerHTML = '<div><strong>'+queued.length+'</strong> 后台任务</div><div><strong>'+items.filter(i=>i.status==="done").length+
      '</strong> 已完成</div><div><strong>'+issues+'</strong> 需关注</div><span>'+eta+'</span>';
    $("batch-nav-title").textContent = queued.length?"批量任务 · "+queued.length:"批量任务";
    const paused = queued.some(item=>item.queue==="paused");
    pause.hidden = !queued.some(item=>item.queue!=="active");
    pause.textContent = paused?"继续队列":"暂停后续";
    pause.disabled = batchRunning;
    downloadReport.textContent = selected.size?"导出已选报告":"导出当前报告";
    downloadReport.disabled = !items.length;
  }
  async function run(ids,operation,repeat=false) {
    if (batchRunning) return;
    batchRunning = true;
    selectionControls();
    try {
      await saveProject();
      const result = await api("/api/production/batch","POST",{action:repeat?"repeat":operation,ids,modelId:model.value || null,prompt:direction.value.trim()});
      status.textContent = result.withdrawn!=null ? "已撤回 "+result.withdrawn+" 条，可以修改后重新生成。" : result.count!=null ? "已提交 "+result.count+" 条，关闭网页后仍会继续处理。" :
        result.paused?"当前视频完成后暂停。":"队列已继续。";
    } catch(error) { status.textContent = error.message; }
    finally { batchRunning = false; await refreshBatch(); }
  }
  async function refreshBatch() {
    if (loading || deleting || !panel.hidden || !toolPage.isConnected) return;
    loading = true;
    try {
      const latest = await api("/api/production/batch");
      if (!toolPage.isConnected || !panel.hidden) return;
      if (items.some(i=>i.queue) && !latest.some(i=>i.queue) && !status.textContent.includes("已撤回")) status.textContent = "后台任务已结束。可查看成片和质检结果。";
      const changed = JSON.stringify(latest)!==JSON.stringify(items);
      items = latest;
      const existing = new Set(items.map(item=>item.id));
      for (const id of selected) if (!existing.has(id)) selected.delete(id);
      if (changed || !list.childElementCount) paint();
      else selectionControls();
      const current = items.find(item=>item.id===project.id);
      if (current && current.revision>project.revision && !state.busy && !switching &&
          lastSaved===JSON.stringify(projectSnapshot())) await switchProject(current.id,3);
    } catch(error) { status.textContent = error.message; }
    finally { loading = false; }
  }
  const idsFor = test=>chosen().filter(test).map(item=>item.id);
  start.onclick = () => run(idsFor(canRender),"render");
  redo.onclick = () => run(idsFor(canRedo),"render",true);
  retry.onclick = () => run(idsFor(failed),"retry");
  withdraw.onclick = () => run(idsFor(waiting),"withdraw");
  pause.onclick = () => run([],items.some(item=>item.queue==="paused")?"resume":"pause");
  let ticks=0;
  const refreshTimer = setInterval(()=>{
    if (!batchRunning && !document.hidden && (items.some(item=>item.queue) || ++ticks%8===0)) refreshBatch();
  },1600);
  toolPage.addEventListener("leave",()=>{
    batchView = {filter,query:query.value,model:model.value,prompt:direction.value};
    packing?.abort();
    clearInterval(refreshTimer);
  },{once:true});
  saveProject().then(refreshBatch).catch(error=>{ status.textContent=error.message; });
}
function batchVideoURL(item) {
  return "/api/projects/"+item.id+"/versions/"+item.videoId+"/video";
}

async function fillMissingScenes(version,title,modelId,report,prompt,signal,onChange) {
  const pending = version.slides.flatMap((slide,index)=>slide.aiConcept ? [] : [index]);
  if (!pending.length) return version.slides.length;
  let failure;
  try {
    report(0,pending.length);
    for (let offset=0;offset<pending.length;offset+=8) {
      const indexes = pending.slice(offset,offset+8);
      const lesson = lessonPayload(version,title);
      const result = await api("/api/lesson/plan-export","POST",{
        ...lesson,slides:indexes.map(index=>lesson.slides[index]),creative:true,
        modelId,videoPrompt:prompt || version.videoPrompt
      },false,signal);
      indexes.forEach((index,position)=>{
        const {plan,aiConcept,aiVisual} = result.slides[position];
        if (aiConcept) Object.assign(version.slides[index],{plan,aiConcept,aiVisual,autoFallback:false});
      });
      report(offset+indexes.length,pending.length);
    }
  } catch (error) { failure = error; }
  const designed = version.slides.filter(slide=>slide.aiConcept).length;
  if (designed>version.slides.length-pending.length) {
    version.draftModel = modelId;
    version.appliedVideoPrompt = prompt || version.videoPrompt || "";
    await onChange();
  }
  if (failure) throw failure;
  return designed;
}

// MP4 已压缩，使用 ZIP 的存储模式。分块计算 CRC，避免将整批成片读入 JS 堆。
async function packBatchVideos(items,load,progress,signal) {
  const crcTable = Uint32Array.from({length:256},(_,value)=>{
    for (let i=0;i<8;i++) value = (value>>>1) ^ (value&1 ? 0xedb88320 : 0);
    return value;
  });
  const encoder = new TextEncoder();
  const files = [], directory = [];
  let offset = 0, dirSize = 0;
  const now = new Date();
  for (const [index,item] of items.entries()) {
    progress(index+1,item.title);
    const file = await load(item);
    const title = Array.from(item.title.replace(/[\\/:*?"<>|\x00-\x1f]/g,"_")).slice(0,90).join("");
    const name = encoder.encode(String(index+1).padStart(3,"0")+"-"+title+".mp4");
    if (offset+file.size+dirSize+98+2*name.length>=2**32 || items.length>=65535)
      throw new Error("压缩包超过 ZIP 格式限制，请分批勾选下载。");
    let crc = -1;
    const reader = file.stream().getReader();
    try {
      while (true) {
        signal.throwIfAborted();
        const {done,value} = await reader.read();
        if (done) break;
        for (let i=0;i<value.length;i++) crc = crcTable[(crc^value[i])&255] ^ (crc>>>8);
      }
    } finally { reader.releaseLock(); }
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0,0x04034b50,true);
    header.setUint16(4,20,true);
    header.setUint16(6,0x800,true);
    header.setUint16(10,(now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1),true);
    header.setUint16(12,((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate(),true);
    header.setUint32(14,~crc,true);
    header.setUint32(18,file.size,true);
    header.setUint32(22,file.size,true);
    header.setUint16(26,name.length,true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0,0x02014b50,true);
    entry.setUint16(4,20,true);
    new Uint8Array(entry.buffer).set(new Uint8Array(header.buffer,4),6);
    entry.setUint32(42,offset,true);
    files.push(header,name,file);
    directory.push(entry,name);
    offset += 30+name.length+file.size;
    dirSize += 46+name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,items.length,true);
  end.setUint16(10,items.length,true);
  end.setUint32(12,dirSize,true);
  end.setUint32(16,offset,true);
  return new Blob([...files,...directory,end],{type:"application/zip"});
}
