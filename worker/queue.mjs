// Durable queue. Only the server holding job_id may checkpoint or publish a result.
const queueStores = new WeakMap();
async function queueStore(db) {
  if (!queueStores.has(db)) queueStores.set(db,(async ()=>{
    await projectStore(db);
    await db.prepare(`CREATE TABLE IF NOT EXISTS lesson_batch_items (project_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued',video_id TEXT,error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,job_id TEXT)`).bind().run();
    for (const [name,type] of Object.entries({job_id:"TEXT",queue:"TEXT",options:"TEXT",tries:"INTEGER DEFAULT 0",
      due:"INTEGER",started:"INTEGER",elapsed:"INTEGER",report:"TEXT",detail:"TEXT",run_id:"TEXT"})) {
      if ((await rows(db,"PRAGMA table_info(lesson_batch_items)")).some(col=>col.name===name)) continue;
      try { await db.prepare("ALTER TABLE lesson_batch_items ADD COLUMN "+name+" "+type).bind().run(); }
      catch(error) { if (!(await rows(db,"PRAGMA table_info(lesson_batch_items)")).some(col=>col.name===name)) throw error; }
    }
  })().catch(error=>{queueStores.delete(db);throw error;}));
  return queueStores.get(db);
}
async function queueCommand(request,user,env) {
  sameOrigin(request);
  if (!env.BACKGROUND_QUEUE) throw new HttpError(503,"后台任务服务未启动。");
  const {action,ids,modelId,prompt} = await readJson(request);
  const db = env.DB;
  if (action==="withdraw") {
    if (!Array.isArray(ids) || !ids.length || ids.some(id=>typeof id!=="string" || !idPattern.test(id))) throw new HttpError(400,"请选择排队中的任务。");
    const stopped=await rows(db,`UPDATE lesson_batch_items SET queue=NULL,options=NULL,detail='',error='',
      status=CASE WHEN video_id IS NULL THEN 'queued' ELSE 'done' END WHERE owner_id=? AND queue IN ('waiting','paused','retry')
      AND project_id IN (SELECT value FROM json_each(?)) RETURNING project_id`,user.id,JSON.stringify(ids));
    return json({withdrawn:stopped.length});
  }
  if (action==="recheck") {
    const id=ids?.[0];
    if (!idPattern.test(id)) throw new HttpError(400,"请选择成片。");
    const item=await db.prepare("SELECT video_id FROM lesson_batch_items WHERE project_id=? AND owner_id=? AND queue IS NULL").bind(id,user.id).first();
    if (!item?.video_id) throw new HttpError(409,"成片不可用或仍在生成中。");
    const report=await (await reviewLessonVersion(queueRequest({modelId}),env,user,id,item.video_id)).json();
    await db.prepare("UPDATE lesson_batch_items SET report=? WHERE project_id=? AND owner_id=? AND video_id=? AND queue IS NULL")
      .bind(JSON.stringify(report),id,user.id,item.video_id).run();
    return json({checked:true});
  }
  if (action==="pause" || action==="resume") {
    const pause = action==="pause";
    await db.prepare("UPDATE lesson_batch_items SET queue=? WHERE owner_id=? AND queue IN (?,?)")
      .bind(pause?"paused":"waiting",user.id,pause?"waiting":"paused",pause?"retry":"paused").run();
    return json({paused:pause});
  }
  if (!["render","retry","repeat"].includes(action) || !Array.isArray(ids) || !ids.length ||
      ids.some(id=>typeof id!=="string" || !idPattern.test(id)) || (modelId!=null && !idPattern.test(modelId))) {
    throw new HttpError(400,"请检查所选任务和模型。");
  }
  const options = JSON.stringify({actorId:user.actorId,modelId,prompt:checkedVideoPrompt(prompt)});
  const runId = crypto.randomUUID();
  const submitted = await rows(db,`UPDATE lesson_batch_items SET queue='waiting',tries=0,options=?,due=?,error='',
    run_id=?,detail='',started=NULL,elapsed=NULL,job_id=NULL,status='queued'
    WHERE owner_id=? AND queue IS NULL AND project_id IN (SELECT value FROM json_each(?))
    AND project_id IN (SELECT id FROM projects WHERE owner_id=? AND deleted_at IS NULL)
    AND (?='repeat' OR (?='retry' AND status='failed') OR (?='render' AND status!='done')) RETURNING project_id`,
    options,Date.now(),runId,user.id,JSON.stringify(ids),user.id,action,action,action);
  return json({count:submitted.length,runId});
}
function queueRequest(data) {
  return new Request("http://localhost/internal",{method:"POST",headers:{"Content-Type":"application/json",Origin:"http://localhost"},body:JSON.stringify(data)});
}
async function queueTemplate(env,user,content) {
  const id = content.templateId;
  if (content.templateSnapshot?.id===id) return content.templateSnapshot;
  const special = {garden:["#e6f6ff","#16394a","#ad481e"],grid:["#fffdf4","#173756","#ae3e22"],bare:["#ffffff","#1b1a17","#1b1a17"]};
  if (Object.hasOwn(special,id)) {
    const [bg,ink,accent] = special[id];
    return {id,bg,ink,accent};
  }
  const found = (await (await api(new Request("http://localhost/api/templates"),"/api/templates",user,env)).json()).find(t=>t.id===id);
  if (!found) throw new HttpError(400,"模板已移除，请打开审核重新选择。");
  return found;
}
export async function runNextLesson(env) {
  const db = env.DB;
  await queueStore(db);
  const now = Date.now(), token = crypto.randomUUID();
  const available = await db.prepare("SELECT 1 FROM lesson_batch_items WHERE queue IN ('waiting','retry','active') AND due<=? LIMIT 1").bind(now).first();
  if (!available) return false;
  const job = await db.prepare(`UPDATE lesson_batch_items SET queue='active',job_id=?,started=?,due=?,status='running',detail='读取稿件'
    WHERE project_id=(SELECT b.project_id FROM lesson_batch_items b JOIN projects p ON p.id=b.project_id AND p.owner_id=b.owner_id
      WHERE p.deleted_at IS NULL AND queue IN ('waiting','retry','active') AND due<=? ORDER BY due,b.rowid LIMIT 1)
    RETURNING project_id,owner_id,tries,options,started`).bind(token,now,now+45000,now).first();
  if (!job) return false;
  const id = job.project_id, owner = job.owner_id;
  const checkpoint = async (set,...args)=>{
    const saved = await db.prepare("UPDATE lesson_batch_items SET "+set+" WHERE project_id=? AND job_id=? RETURNING project_id")
      .bind(...args,id,token).first();
    if (!saved) throw new HttpError(409,"任务已被接管。");
  };
  const heartbeat = setInterval(()=>checkpoint("due=?",Date.now()+45000).catch(()=>{}),10000);
  try {
    const account = await db.prepare("SELECT username FROM auth_accounts WHERE user_id=?").bind(owner).first();
    if (!account || (await accountState(env,account.username)).blocked) throw new HttpError(403,"账号已停用。");
    const options=JSON.parse(job.options);
    const user = {id:owner,publicGuest:owner===publicMemberId || account.username.startsWith(visitorPrefix)};
    if (owner===publicMemberId && options.actorId) {
      const actor=await db.prepare("SELECT username FROM auth_accounts WHERE user_id=? AND role='member'").bind(options.actorId).first();
      if (!actor?.username.startsWith(visitorPrefix) || (await accountState(env,actor.username)).blocked) throw new HttpError(403,"提交账号已停用。");
      user.actorId=options.actorId;
    }
    const record = await db.prepare("SELECT title,content,revision FROM projects WHERE id=? AND owner_id=? AND deleted_at IS NULL").bind(id,owner).first();
    if (!record) throw new HttpError(404,"稿件已移除。");
    const version = JSON.parse(record.content);
    const {modelId,prompt} = options;
    const template = await queueTemplate(env,user,version);
    if (version.templateSnapshot?.id!==template.id) version.templateSnapshot=template;
    const {bg,ink,accent} = template;
    const style = template.kind==="video"?"board":template.id;
    const settings = productionTemplate(template.production);
    const slides = version.slides;
    if (!slides?.length) throw new HttpError(400,"没有可用分镜。");
    const lesson = {title:record.title,source:version.source || "",style,slides,fontId:version.fontId || undefined,
      theme:style==="board"?undefined:{bg,ink,accent},motion:version.motion || settings.motion,
      introSeconds:version.introSeconds ?? .8,canvas:settings.canvas};
    async function save() {
      const row = await db.prepare(`UPDATE projects SET content=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND owner_id=? AND deleted_at IS NULL AND revision=? AND EXISTS
        (SELECT 1 FROM lesson_batch_items WHERE project_id=? AND job_id=?) RETURNING revision`)
        .bind(JSON.stringify(version),id,owner,record.revision,id,token).first();
      if (!row) throw new HttpError(409,"稿件已修改，请按最新内容重新生成。");
      record.revision = row.revision;
    }
    const pending = slides.filter(slide=>!slide.aiConcept);
    for (let i=0;i<pending.length;i+=8) {
      await checkpoint("detail=?","准备画面 "+i+" / "+pending.length);
      const chunk = pending.slice(i,i+8);
      const result = await (await planLessonForExport(queueRequest({...lesson,slides:chunk,modelId,
        videoPrompt:prompt || version.videoPrompt,creative:true}),user,env)).json();
      result.slides.forEach(({aiConcept,aiVisual,plan},index)=>{
        if (aiConcept) Object.assign(chunk[index],{aiConcept,aiVisual,plan,autoFallback:false});
      });
      version.draftModel = modelId;
      version.appliedVideoPrompt = result.videoPrompt;
      await save();
    }
    if (slides.some(slide=>!slide.aiConcept)) throw new HttpError(502,"部分分镜尚未完成。");
    await checkpoint("detail=?","渲染中");
    const video = await (await exportLesson(queueRequest({...lesson,job:token,
      archive:{projectId:id,templateId:version.templateId,draft:version.draft,batch:true,requireCreative:true}}),env,user)).json();
    await checkpoint("detail=?","检查成片");
    const report = video.quality || {checked:false,warnings:["没有收到音画检测结果"]};
    if (!report.modelReview) {
      try { Object.assign(report,await (await reviewLessonVersion(queueRequest({modelId}),env,user,id,video.id)).json()); }
      catch(error) { report.reviewError = error instanceof HttpError ? error.message : "模型复核暂不可用"; }
    }
    Object.assign(version,{videoId:video.id,step:4,reached:4});
    await save();
    await checkpoint("queue=NULL,status='done',video_id=?,report=?,elapsed=?,job_id=NULL,detail='',error='',options=NULL",
      video.id,JSON.stringify(report),Date.now()-now);
  } catch(error) {
    const message = error instanceof HttpError ? error.message : "处理异常，请检查渲染环境。";
    const retry = job.tries<2 && ([500,502,504].includes(error.status) || (error.status===429 && !message.includes("上限")) || error.status===503 && !message.includes("模型"));
    await checkpoint("queue=?,status=?,tries=tries+1,due=?,error=?,job_id=NULL,detail='',elapsed=?",
      retry?"retry":null,retry?"queued":"failed",Date.now()+5000*(job.tries+1),message,Date.now()-now).catch(()=>{});
  } finally { clearInterval(heartbeat); }
  return true;
}
