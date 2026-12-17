"use strict";
function freezeTemplate(t) {
  if (!t) return null;
  const {id,name,bg,ink,accent,kind,production} = t;
  return {id,name,bg,ink,accent,kind,production};
}
function paperTemplate() {
  const layer = (field,x,y,w,h,size,color,text="",start=0,align="left")=>({
    field,x,y,w,h,size,color,text,font:"bold",align,start,end:100,enter:start?"rise":"none",exit:"none"
  });
  const dark="#162f51",jade="#25565b",gold="#e3a43f";
  const body=[
    layer("rect",0,0,960,20,20,jade),layer("rect",58,62,124,36,20,jade),
    layer("fixed",58,62,124,36,16,"#ffffff","知识讲解",0,"center"),
    layer("number",828,54,68,48,22,jade,"",0,"right"),
    layer("title",58,120,840,86,40,dark),
    layer("rect",58,225,841,165,20,"#ffffff"),layer("rect",58,225,20,165,20,gold),
    layer("visual",103,245,535,124,30,dark,"",5),layer("image",658,240,220,134,18,dark)
  ];
  return {id:"paper",name:"青玉讲义",description:"固定标题、正文、页码和插图位置，适合批量讲解",kind:"slide",
    bg:"#f3f4ed",ink:dark,accent:gold,production:JSON.stringify({canvas:{pages:{body}}})};
}
function bindPageDrag(list,selector,move){
  let from=-1;
  function clear(){
    list.querySelectorAll(".drop-target").forEach(el=>el.classList.remove("drop-target"));
  }
  const at=e=>Array.from(list.querySelectorAll(selector)).indexOf(e.target.closest(selector));
  list.ondragstart=e=>{
    from=at(e);
    if(from<0)return;
    e.dataTransfer.effectAllowed="move";
    e.dataTransfer.setData("text/plain",String(from+1));
  };
  list.ondragover=e=>{
    const to=at(e);
    if(from<0||to<0)return;
    e.preventDefault();clear();
    if(to!==from)e.target.closest(selector).classList.add("drop-target");
  };
  list.ondragend=()=>{clear();from=-1;};
  list.ondrop=e=>{
    if(from<0)return;
    e.preventDefault();
    const start=from,to=at(e);clear();from=-1;
    if(to>=0 && start!==to)move(start,to);
  };
}
function mountLayoutEditor(form,settings) {
  const page = form.closest(".tool-page");
  page.classList.add("layout-studio");
  const fields = form.elements;
  form.elements.namedItem("name").placeholder="输入模板名称";
  const editor = document.createElement("section");
  const config = document.createElement("details");
  config.innerHTML = "<summary>表头与字段 · 默认版式 · 图片要求</summary>";
  const buttonRow = form.querySelector(".actions");
  while (form.children[2] && form.children[2]!==form.querySelector("[role=status]")) config.append(form.children[2]);
  form.insertBefore(config,buttonRow.previousElementSibling);
  form.insertBefore(editor,config);
  editor.className = "layout-editor";
  editor.innerHTML = `
    <section class="import-band" id="import-band">
      <input type="file" hidden id="external-template">
      <button type="button" id="import-template"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6"/></svg>一键导入模板</button>
      <div><strong>拖入 PPTX、PDF、图片或文档</strong><small>模板内容会交给所选模型分析，图片和 PDF 需支持视觉输入。</small></div>
      <label>AI 模型<select id="import-model"><option value="">服务器默认模型</option></select></label>
    </section>
    <p id="import-result" aria-live="polite" hidden></p>
    <div class="split layout-head"><label class="check"><input id="fixed-layout" type="checkbox">固定元素布局</label>
    <span class="hint">拖动定位 · 双击编辑文字 · 方向键微调 · Shift 加速</span></div>
    <div class="layout-body">
      <aside class="page-rail">
        <div class="split"><strong>页面顺序</strong><small>从上到下 ↓</small></div>
        <div id="layout-page" aria-label="版式列表"></div>
        <div class="order-buttons"><button type="button" id="page-up">↑ 上移</button><button type="button" id="page-down">↓ 下移</button><button type="button" id="remove-page">删除页</button></div>
        <label>版式名称<input id="page-name" maxlength="24"></label>
        <div class="order-buttons"><button type="button" data-add="cover">＋ 封面</button><button type="button" data-add="last">＋ 尾页</button></div>
        <div class="order-buttons"><input type="number" id="layout-number" min="1" max="200" value="2" aria-label="指定页码"><button type="button" data-add="custom">＋ 指定页</button></div>
        <div class="hint" id="order-help" aria-live="polite">拖动调整版式，按稿件页码播放。未指定的页沿用正文。</div>
      </aside>
      <div class="layout-main">
        <div class="layout-nav art-tools">
          <input id="art-file" type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" multiple hidden>
          <button type="button" id="pick-art">＋ 上传文件</button>
          <button type="button" data-layer="fixed">＋ 文字</button><button type="button" data-layer="image">＋ 图片框</button><button type="button" data-layer="rect">＋ 色块</button>
          <button type="button" id="undo-layer">撤销</button><button type="button" id="redo-layer">重做</button>
        </div>
        <div class="hint" id="art-message" aria-live="polite">可将多张 PNG / JPG 直接拖到画布上，每张最大 12 MB。</div>
        <div class="stage-wrap"><div id="layout-stage"><div class="subtitle-zone">字幕保留区 · 旁白自动同步</div></div></div>
        <div class="layout-nav"><button type="button" id="try-motion">播放动画</button><input id="layout-time" type="range" min="0" max="100" value="0" aria-label="预览进度"><output id="time-readout">全览</output><button type="button" id="all-layers">显示全部</button></div>
        <div class="layout-nav"><label class="file-label">上传模板字体<input id="layout-font" type="file" accept=".ttf,.otf,.ttc"></label><span id="layout-face" class="hint"></span><button type="button" id="clear-font">移除字体</button></div>
        <p class="hint">拖动画面元素，右下角缩放。百分比以每页旁白时长为准。指定页优先于封面、尾页和正文。</p>
      </div>
      <div class="layer-panel"><h3>元素属性</h3>
        <label>图层<select id="layer-choice"></select></label>
        <div class="order-buttons placement"><button type="button" data-place="0">靠左</button><button type="button" data-place=".5">居中</button><button type="button" data-place="1">靠右</button><button type="button" data-place="middle">垂直居中</button></div>
        <div id="inspector"></div>
        <div class="layout-nav"><button type="button" id="duplicate-layer">复制</button><button type="button" id="layer-up">上移</button><button type="button" id="layer-down">下移</button><button type="button" id="remove-layer">删除</button></div>
      </div>
    </div>`;
  const lock = $("fixed-layout"), stage = $("layout-stage"), pageMenu = $("layout-page"), panel = $("inspector");
  const title = {cover:"封面",body:"正文",last:"尾页",title:"标题",visual:"画面文字",fixed:"固定文字",number:"页码",rect:"色块",image:"本页图片",logo:"Logo",artwork:"图片素材"};
  const make = (field,x,y,w,h,size,color)=>({field,x,y,w,h,size,color,font:"bold",align:"left",start:0,end:100,enter:"none",exit:"none",text:"关键词"});
  const original = settings.canvas;
  let fontId=settings.fontId, fontName=settings.fontName, customFace;
  function fontLabel(){
    $("layout-face").textContent=fontId?fontName+" · 应用于“项目字体”图层":"使用系统字体";
    $("clear-font").hidden=!fontId;
  }
  fontLabel();
  $("layout-font").onchange=async e=>{
    const file=e.target.files[0];if(!file)return;
    const msg=form.querySelector("[role=status]");
    const save=form.querySelector("button.primary");
    save.disabled=true;
    try {
      const font=await productionRequest("font",file);
      fontId=font.id;fontName=file.name; fontLabel();
      if(!["image","logo","artwork","rect"].includes(current().field)) current().font="project";
      msg.textContent="";
      try {
        customFace=await new FontFace("StudioLayerFont",await file.arrayBuffer()).load();
        document.fonts.add(customFace);
      } catch { msg.textContent="字体已上传，浏览器无法预览该格式，请在审核页查看。"; }
      refresh();
    } catch(error){ msg.textContent=error.message; }
    finally{save.disabled=false;e.target.value="";}
  };
  $("clear-font").onclick=()=>{fontId=fontName=null;if(customFace)document.fonts.delete(customFace);fontLabel();refresh();};
  if (!original && !findTemplate(state.templateId)) {
    fields.bg.value="#f4f6ff";fields.ink.value="#192e5a";fields.accent.value="#5046db";
  }
  let uploading=false;
  const pick=$("art-file"), message=$("art-message"), choose=$("pick-art");
  const bottom=l=>["rect","artwork"].includes(l.field)?540:432;
  async function uploadArt(files,event,replacing=false){
    if(!files.length || uploading)return;
    if(!replacing && layers().length+files.length>20){
      message.textContent="每个版式最多 20 层，还可以添加 "+(20-layers().length)+" 张。";return;
    }
    const box=stage.getBoundingClientRect();
    const onStage=event && stage.contains(event.target);
    const cx=onStage?(event.clientX-box.left)*960/box.width:480;
    const cy=onStage?(event.clientY-box.top)*540/box.height:245;
    const save=form.querySelector("button.primary");
    const errors=[];
    let count=0;
    uploading=true;
    editor.inert=true;
    save.disabled=true;
    try{
      for(const file of files){
        if(!/\.(png|jpe?g)$/i.test(file.name) || file.size>12000000){
          errors.push(file.name+" 仅支持 12 MB 以内的 PNG 或 JPG");continue;
        }
        message.textContent="正在上传 "+file.name+"…";
        try{
          const {id}=await productionRequest("artwork",file);
          if(!page.isConnected)return;
          if(replacing){
            remember();Object.assign(current(),{asset:id,text:file.name});refresh();
          }else{
            const image=new Image();
            image.src=lessonURL("/api/production/image/"+id);
            await image.decode();
            if(!page.isConnected)return;
            const scale=Math.min(320/image.width,220/image.height);
            const w=Math.max(20,Math.round(image.width*scale)),h=Math.max(20,Math.round(image.height*scale));
            const x=bounded(cx-w/2+count*18,0,960-w),y=bounded(cy-h/2+count*18,0,540-h);
            add({...make("artwork",x,y,w,h,20,"#000000"),asset:id,text:file.name,fit:"contain"});
          }
          count++;
        }catch(error){errors.push(error.message);}
      }
      message.textContent=[count?(replacing?"已替换图片":"已添加 "+count+" 张 · 拖动定位，右下角缩放"):"",...errors].filter(Boolean).join(" · ");
    }finally{uploading=false;editor.inert=false;save.disabled=false;}
  }
  choose.onclick=()=>pick.click();
  pick.onchange=()=>{uploadArt([...pick.files]);pick.value="";};
  let imported=false;
  const picker=$("external-template"), model=$("import-model"), feedback=$("import-result");
  for(const choice of models.filter(m=>modelKind(m)==="draft"))model.add(new Option(choice.name,choice.id));
  if(state.draftModel && [...model.options].some(o=>o.value===state.draftModel))model.value=state.draftModel;
  else if(model.options.length===2)model.selectedIndex=1;
  const saveButton=form.querySelector("button.primary");
  const abort=new AbortController();
  page.addEventListener("leave",()=>abort.abort(),{once:true});
  async function importFile(files){
    if(uploading || !files.length)return;
    feedback.hidden=false;feedback.className="";
    if(files.length!==1 || files[0].size>20000000){
      feedback.textContent="一次请选择一个 20 MB 以内的模板。";return;
    }
    const file=files[0];
    uploading=true;editor.inert=saveButton.disabled=true;
    feedback.textContent="正在分析 "+file.name+" 的页面、图层和内容绑定…";
    try{
      const result=await productionRequest("template",file,null,abort.signal,model.value);
      if(!page.isConnected)return;
      remember();
      pages=result.canvas.pages;names=result.canvas.names || {};key=order()[0];index=0;
      imported=true;lock.checked=true;
      fields.namedItem("name").value=file.name.replace(/\.[^.]+$/,"").slice(0,30) || "导入模板";
      for(const k of ["bg","ink","accent"])fields[k].value=result[k];
      lock.onchange();
      const count=Object.keys(pages).length;
      const bindings=Object.values(pages).flat().filter(l=>["title","visual","image","number"].includes(l.field)).length;
      feedback.textContent=[result.analyzed?"AI 分析完成":"已解析演示文稿",count+" 页",bindings+" 个动态字段",...result.notes,"保存时将新增模板"].join(" · ");
    }catch(error){
      feedback.className="import-error";feedback.textContent=error.message+" 当前编辑内容已保留。";
    }finally{uploading=false;editor.inert=saveButton.disabled=false;}
  }
  $("import-template").onclick=()=>picker.click();
  picker.onchange=()=>{importFile([...picker.files]);picker.value="";};
  bindSubmissionDrop(editor,(files,event)=>{
    const graphic=files.every(f=>/\.(png|jpe?g)$/i.test(f.name));
    if(lock.checked && graphic && !event.target.closest("#import-band"))uploadArt(files,event);
    else importFile(files);
  },()=>!uploading);
  let pages = structuredClone(original?.pages || {body:[
    make("rect",52,55,20,74,18,fields.accent.value),make("title",92,52,786,80,40,fields.ink.value),
    make("visual",92,150,500,235,30,fields.ink.value),make("image",612,142,290,244,20,fields.ink.value)
  ]});
  let names=structuredClone(original?.names || {});
  const pageName=k=>names[k] || title[k] || "第 "+k+" 页版式";
  function order(){
    const keys=Object.keys(pages).filter(k=>k!=="body" && k!=="last" && k!=="cover").sort((a,b)=>a-b);
    if(pages.cover)keys.unshift("cover");
    let first=1;
    while(pages[first] || (first===1 && pages.cover))first++;
    const at=keys.findIndex(k=>Number(k)>first);
    keys.splice(at<0?keys.length:at,0,"body");
    if(pages.last)keys.push("last");
    return keys;
  }
  function renderOrder(){
    const keys=order(),selected=keys.indexOf(key);
    const scroll=pageMenu.scrollTop;
    pageMenu.replaceChildren();
    keys.forEach((k,i)=>{
      const row=document.createElement("button");
      row.type="button";row.draggable=true;row.dataset.slot=k;
      row.setAttribute("aria-current",String(k===key));
      const role=k==="body"?(keys.length===1?"所有页面":"其余页"):k==="cover"?(pages[1]?"被第 1 页覆盖":"首页"):k==="last"?"末页":"第 "+k+" 页";
      row.innerHTML='<span aria-hidden="true">⠿</span><span class="sample"></span><span><b>'+esc(pageName(k))+'</b><small>'+role+'</small></span>';
      const mini=row.querySelector(".sample");
      mini.style.backgroundColor=fields.bg.value;
      layoutThumbnail(mini,{name:"标题"},{pages:{body:pages[k]}});
      row.onclick=()=>{key=k;index=0;refresh();};
      pageMenu.append(row);
    });
    pageMenu.scrollTop=scroll;
    const active=pageMenu.children[selected];
    if(active.offsetTop<scroll)pageMenu.scrollTop=active.offsetTop;
    else if(active.offsetTop+active.offsetHeight>scroll+pageMenu.clientHeight)pageMenu.scrollTop=active.offsetTop+active.offsetHeight-pageMenu.clientHeight;
    $("page-up").disabled=selected===0;
    $("page-down").disabled=selected===keys.length-1;
    $("remove-page").disabled=keys.length===1;
    $("page-name").value=pageName(key);
    for(const k of ["cover","last"])editor.querySelector('[data-add="'+k+'"]').disabled=!!pages[k];
  }
  function movePage(from,to){
    const keys=order();
    if(to<0 || to>=keys.length || from===to)return;
    remember();
    const items=keys.map(k=>[pages[k],pageName(k)]);
    items.splice(to,0,items.splice(from,1)[0]);
    keys.forEach((k,i)=>{[pages[k],names[k]]=items[i];});
    key=keys[to];index=0;refresh();
    $("order-help").textContent="已移动「"+pageName(key)+"」。稿件段落顺序不变。";
  }
  bindPageDrag(pageMenu,"button[data-slot]",movePage);
  for(const [id,delta] of [["page-up",-1],["page-down",1]]){
    $(id).onclick=()=>{const i=order().indexOf(key);movePage(i,i+delta);};
  }
  $("page-name").onfocus=()=>remember();
  $("page-name").oninput=e=>{
    names[key]=e.target.value.trim();
    pageMenu.querySelector('[aria-current=true] b').textContent=pageName(key);
    $("undo-layer").disabled=false;
  };
  $("page-name").onchange=renderOrder;
  $("remove-page").onclick=()=>{
    const keys=order(),i=keys.indexOf(key),removed=pageName(key);
    const compact=imported || keys.every(k=>names[k]);
    const sequential=keys.every((k,j)=>k==="cover" || k==="last" || k==="body" || Number(k)===j+1);
    if(keys.length===1)return;
    remember();
    if(key==="body"){
      const donor=keys[i+1] || keys[i-1];
      names.body=pageName(donor);pages.body=pages[donor];
      delete pages[donor];delete names[donor];
    }else{
      delete pages[key];delete names[key];key=keys[i+1] || keys[i-1];
    }
    if(sequential && compact){
      const remaining=order().map(k=>[pages[k],pageName(k)]);
      const n=remaining.length;
      pages={};names={};
      remaining.forEach(([ls,name],j)=>{
        const slot=n===1?"body":j===0?"cover":n>=3 && j===n-1?"last":j===(n===2?1:n-2)?"body":String(j+1);
        pages[slot]=ls;names[slot]=name;
      });
      key=order()[Math.min(i,n-1)];
    }
    index=0;refresh();
    $("order-help").textContent="已删除「"+removed+"」版式，可撤销。稿件页数不变。";
  };
  let key=order()[0], index=0, time=null, play=0;
  const history=[],future=[];
  const layers=()=>pages[key], current=()=>layers()[index];
  const snapshot=()=>structuredClone({pages,names,key,index,imported,enabled:lock.checked,
    palette:["bg","ink","accent"].map(k=>fields[k].value),templateName:fields.namedItem("name").value});
  const remember=()=>{history.push(snapshot());if(history.length>35)history.shift();future.length=0;$("redo-layer").disabled=true;};
  function restore(from,to){
    if(!from.length || uploading)return;
    to.push(snapshot());
    const saved=from.pop();
    ({pages,names,key,index,imported}=saved);
    ["bg","ink","accent"].forEach((k,i)=>fields[k].value=saved.palette[i]);
    fields.namedItem("name").value=saved.templateName;
    lock.checked=saved.enabled;lock.onchange();
    feedback.hidden=true;
    $("order-help").textContent=from===history?"已撤销上一步。":"已重做。";
  }
  const fieldName=f=>title[f] || f.slice(4);
  const selectOptions=(choices,selected)=>Object.entries(choices).map(([k,v])=>'<option value="'+esc(k)+'"'+(k===selected?' selected':'')+'>'+esc(v)+'</option>').join("");
  const bounded=(value,min,max)=>Math.max(min,Math.min(max,Math.round(value)));
  function geometry(l) {
    l.x=bounded(l.x,0,940);l.y=bounded(l.y,0,bottom(l)-20);
    l.w=bounded(l.w,20,960-l.x);l.h=bounded(l.h,20,bottom(l)-l.y);
    l.start=bounded(l.start,0,95);l.end=bounded(l.end,l.start+5,100);
    l.size=bounded(l.size,12,88);
  }
  function draw(){
    stage.style.backgroundColor=fields.bg.value;
    stage.querySelectorAll(".stage-layer").forEach(el=>el.remove());
    const sample = imported?{}:state.slides?.[key==="last"?state.slides.length-1:Math.max(0,(Number(key)||order().indexOf(key)+1)-1)] || {};
    layers().forEach((l,i)=>{
      const el=document.createElement("div");
      el.className="stage-layer";el.dataset.layerIndex=i;
      el.classList.toggle("picked",index===i && time==null);
      let opacity=1, shift=0;
      if(time!=null && fields.motion.value!=="static"){
        const a=Math.min(1,Math.max(0,(time-l.start)/5)), b=Math.min(1,Math.max(0,(l.end-time)/5));
        opacity=time<l.start||time>l.end?0:Math.min(l.enter==="none"?1:a,l.exit==="none"?1:b);
        shift=(l.enter==="rise"?1-a:0)-(l.exit==="rise"?1-b:0);
      }
      Object.assign(el.style,{left:l.x+"px",top:(l.y+shift*16)+"px",width:l.w+"px",height:l.h+"px",opacity,
        fontFamily:l.font==="project" && fontId ? "StudioLayerFont, Microsoft YaHei" : "Microsoft YaHei",fontSize:l.size+"px",color:l.color,fontWeight:l.font==="bold"?"700":"400",textAlign:l.align});
      if(l.field==="rect") el.style.background=l.color;
      else if(l.asset || l.field==="image"){
        const asset=l.asset || sample.image;
        if(asset){const img=document.createElement("img");img.draggable=false;img.style.objectFit=l.fit||"contain";img.src=lessonURL("/api/production/image/"+asset);el.append(img);}
        else {el.classList.add("image-slot");el.textContent="本页图片";}
      } else {
        const text=document.createElement("span");
        text.textContent=({title:sample.title || (l.text && l.text!=="关键词"?l.text:"探索光与影"),visual:sample.visual || (l.text && l.text!=="关键词"?l.text:"太阳位置越低，影子越长。"),number:String(order().indexOf(key)+1).padStart(2,"0"),fixed:l.text})[l.field] ?? sample.variables?.[l.field.slice(4)] ?? "【"+fieldName(l.field)+"】";
        el.append(text);
      }
      const handle=document.createElement("i");el.append(handle);stage.append(el);
    });
    $("time-readout").textContent=time==null?"全览":Math.round(time)+"%";
    $("layout-time").value=time??0;
  }
  function controls(){
    index=bounded(index,0,layers().length-1);
    const l=current();
    renderOrder();
    $("layer-choice").innerHTML=selectOptions(Object.fromEntries(layers().map((v,i)=>[i,(i+1)+" · "+(v.field==="artwork"?v.text:fieldName(v.field))])),String(index));
    const props={title:"标题",visual:"画面文字",number:"页码",fixed:"固定文字"};
    fields.variables.value.split(/[,，]/).map(v=>v.trim()).filter(Boolean).forEach(v=>props["var:"+v]=v);
    const select=(name,label,choices)=>'<label>'+label+'<select data-prop="'+name+'">'+selectOptions(choices,l[name])+'</select></label>';
    const num=(name,label)=>'<label>'+label+'<input type="number" data-prop="'+name+'" value="'+l[name]+'"></label>';
    const fx={none:"无",fade:"淡化",rise:"上移"};
    const isText=!["rect","logo","artwork","image"].includes(l.field);
    panel.innerHTML=(isText?select("field","内容绑定",props)+(l.field==="fixed"?'<label>固定文字<input maxlength="128" data-prop="text" value="'+esc(l.text)+'"></label>':""):"")+
      '<div class="fields">'+num("x","横坐标")+num("y","纵坐标")+num("w","宽度")+num("h","高度")+
      (isText?num("size","字号")+select("align","对齐",{left:"左对齐",center:"居中",right:"右对齐"})+select("font","字形",{bold:"黑体 · 粗",regular:"黑体 · 常规",project:"项目字体"}):"")+
      (isText||l.field==="rect"?'<label>颜色<input type="color" data-prop="color" value="'+esc(l.color)+'"></label>':"")+
      num("start","出现 %")+num("end","结束 %")+select("enter","入场",fx)+select("exit","出场",fx)+'</div>';
    if(l.field==="artwork"){
      panel.insertAdjacentHTML("afterbegin",'<div class="layout-nav"><button type="button" id="swap-art">替换文件</button><button type="button" id="fill-art">铺满并置底</button><input id="swap-file" hidden type="file" accept=".png,.jpg,.jpeg"></div>'+select("fit","显示方式",{contain:"完整显示",cover:"铺满裁剪",fill:"拉伸填满"}));
      $("swap-art").onclick=()=>$("swap-file").click();
      $("swap-file").onchange=e=>{uploadArt([...e.target.files],null,true);e.target.value="";};
      $("fill-art").onclick=()=>{
        remember();layers().splice(index,1);
        layers().unshift({...l,x:0,y:0,w:960,h:540,fit:"cover"});index=0;refresh();
      };
    }
    $("remove-layer").disabled=layers().length===1;
    $("layer-up").disabled=index===layers().length-1;
    $("layer-down").disabled=!index;
    $("undo-layer").disabled=!history.length;
    $("redo-layer").disabled=!future.length;
    $("duplicate-layer").disabled=layers().length>=20;
  }
  function refresh(){cancelAnimationFrame(play);time=null;controls();draw();}
  function add(l){if(layers().length>=20){message.textContent="已达 20 层上限。";return;}remember();layers().push(l);index=layers().length-1;refresh();}
  const observer=new ResizeObserver(()=>{stage.style.transform="scale("+stage.parentElement.clientWidth/960+")";});
  observer.observe(stage.parentElement);
  page.addEventListener("leave",()=>{observer.disconnect();cancelAnimationFrame(play);if(customFace)document.fonts.delete(customFace);});
  lock.checked=!!original || !findTemplate(state.templateId)?.personal;
  lock.onchange=()=>{editor.querySelector(".layout-body").hidden=!lock.checked;refresh();};
  lock.onchange();
  fields.bg.onfocus=remember;
  fields.bg.oninput=()=>{refresh();};
  for(const color of [fields.ink,fields.accent]){
    let old=color.value;
    color.onfocus=()=>{old=color.value;remember();};
    color.oninput=()=>{
      for(const l of Object.values(pages).flat()) if(l.color.toLowerCase()===old) l.color=color.value;
      old=color.value;refresh();
    };
  }
  fields.variables.onchange=controls;
  $("layer-choice").onchange=e=>{index=Number(e.target.value);refresh();};
  panel.onfocusin=e=>{if(e.target.dataset.prop)remember();};
  panel.oninput=e=>{
    const prop=e.target.dataset.prop;
    if(!prop)return;
    current()[prop]=e.target.type==="number"?Number(e.target.value):e.target.value;
    geometry(current());draw();
  };
  panel.onchange=e=>{
    renderOrder();
    if (e.target.dataset.prop==="field") refresh();
    else if(e.target.type==="number") e.target.value=current()[e.target.dataset.prop];
    $("undo-layer").disabled=false;
  };
  let lastPress;
  stage.onpointerdown=e=>{
    const node=e.target.closest(".stage-layer");
    if(!node || e.button!==0)return;
    e.preventDefault();index=Number(node.dataset.layerIndex);
    if(lastPress?.layer===current() && performance.now()-lastPress.at<370 && e.target.tagName!=="I"){
      lastPress=null;editText(e);return;
    }
    lastPress={layer:current(),at:performance.now()};
    let moved=false;
    const resize=e.target.tagName==="I", scale=960/stage.getBoundingClientRect().width;
    const l=current(),initial={...l};
    stage.setPointerCapture(e.pointerId);
    refresh();
    stage.onpointermove=event=>{
      const dx=(event.clientX-e.clientX)*scale,dy=(event.clientY-e.clientY)*scale;
      if(!moved){if(Math.abs(dx)+Math.abs(dy)<2)return;remember();moved=true;lastPress=null;}
      if(resize && l.field==="artwork" && l.fit==="contain"){
        const factor=Math.min((960-l.x)/initial.w,(540-l.y)/initial.h,Math.max(20/initial.w,20/initial.h,1+(dx*initial.w+dy*initial.h)/(initial.w**2+initial.h**2)));
        l.w=initial.w*factor;l.h=initial.h*factor;
      }else if(resize){l.w=initial.w+dx;l.h=initial.h+dy;}
      else {l.x=bounded(initial.x+dx,0,960-l.w);l.y=bounded(initial.y+dy,0,bottom(l)-l.h);}
      geometry(l);draw();
    };
    stage.onlostpointercapture=()=>{stage.onpointermove=null;refresh();};
  };
  editor.onclick=e=>{
    const {add:pageType,layer}=e.target.dataset;
    if(pageType){
      const k=pageType==="custom"?String(bounded(Number($("layout-number").value),1,200)):pageType;
      if(!pages[k] && Object.keys(pages).length>=24){$("order-help").textContent="最多 24 个版式。";return;}
      if((k==="cover" && pages[1]) || (k==="1" && pages.cover)){
        $("order-help").textContent="首页已有版式，请先删除或直接编辑。";return;
      }
      if(!pages[k]){remember();pages[k]=structuredClone(layers());}
      key=k;index=0;refresh();
      let next=2;while(pages[next] && next<200)next++;
      $("layout-number").value=next;
      $("order-help").textContent="已选中「"+pageName(key)+"」。拖动可调整版式顺序。";
    }
    if(layer)add(make(layer,136,166,330,92,30,fields.accent.value));
  };
  $("remove-layer").onclick=()=>{remember();layers().splice(index,1);refresh();};
  function reorder(delta){remember();const l=layers().splice(index,1)[0];index+=delta;layers().splice(index,0,l);refresh();}
  $("layer-up").onclick=()=>reorder(1);$("layer-down").onclick=()=>reorder(-1);
  $("undo-layer").onclick=()=>restore(history,future);
  $("redo-layer").onclick=()=>restore(future,history);
  $("duplicate-layer").onclick=()=>{
    const l=structuredClone(current());
    l.x=Math.min(960-l.w,l.x+16);l.y=Math.min(bottom(l)-l.h,l.y+16);add(l);
  };
  for(const button of editor.querySelectorAll("[data-place]")){
    button.onclick=()=>{
      const l=current();remember();
      const pos=button.dataset.place;
      if(pos==="middle")l.y=Math.round((bottom(l)-l.h)/2);
      else l.x=Math.round((960-l.w)*Number(pos));
      refresh();
    };
  }
  function editText(e){
    const node=e.target.closest(".stage-layer");
    if(!node)return;
    index=Number(node.dataset.layerIndex);refresh();
    const field=panel.querySelector('[data-prop="text"]') || panel.querySelector('[data-prop="field"]');
    if(!field)return;
    if(field.tagName==="SELECT"){
      $("order-help").textContent="动态字段随稿件变化。选择固定文字后可直接输入。";
    }
    field.focus();field.select?.();
  };
  document.addEventListener("keydown",e=>{
    if(!page.isConnected || page.hidden || !lock.checked || uploading || e.target.closest("input,textarea,select,[contenteditable]"))return;
    if(e.ctrlKey || e.metaKey){
      const action={z:e.shiftKey?"redo-layer":"undo-layer",y:"redo-layer",d:"duplicate-layer"}[e.key.toLowerCase()];
      if(action){e.preventDefault();$(action).click();}
      return;
    }
    if(e.key==="Delete"){e.preventDefault();$("remove-layer").click();return;}
    const offset={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(!offset)return;
    e.preventDefault();if(!e.repeat)remember();
    const l=current(),step=e.shiftKey?10:1;
    l.x=bounded(l.x+step*offset[0],0,960-l.w);
    l.y=bounded(l.y+step*offset[1],0,bottom(l)-l.h);refresh();
  },{signal:abort.signal});
  $("layout-time").oninput=e=>{cancelAnimationFrame(play);time=Number(e.target.value);draw();};
  $("all-layers").onclick=refresh;
  $("try-motion").onclick=()=>{
    cancelAnimationFrame(play);
    const start=performance.now();
    function animate(now){time=Math.min(100,(now-start)/40);draw();if(time<100)play=requestAnimationFrame(animate);}
    play=requestAnimationFrame(animate);
  };
  return {imported:()=>imported,uploading:()=>uploading,value:()=>lock.checked?{pages,names}:undefined,font:()=>({fontId,fontName})};
}


function layoutThumbnail(host,template,canvas){
  const page = canvas.pages["1"] || canvas.pages.cover || canvas.pages.body;
  host.classList.add("fixed-sample");
  host.replaceChildren();
  for (const l of page) {
    const block = document.createElement("span");
    block.className = "sample-element";
    Object.assign(block.style,{left:l.x/9.6+"%",top:l.y/5.4+"%",width:l.w/9.6+"%",height:l.h/5.4+"%",fontSize:l.size/9.6+"cqw",
      fontWeight:l.font==="bold"?"700":"400",color:l.color,justifyContent:({left:"start",center:"center",right:"end"})[l.align]});
    if(l.field==="rect")block.style.background=l.color;
    else if(l.asset){
      const logo=document.createElement("img");logo.style.objectFit=l.fit||"contain";logo.src=lessonURL("/api/production/image/"+l.asset);block.append(logo);
    } else if(l.field==="image")block.style.border="1px dashed #95a2c1";
    else block.textContent=({title:template.name,visual:"太阳越低，影子越长。",fixed:l.text,number:"01"})[l.field] || l.field.slice(4);
    host.append(block);
  }
}
