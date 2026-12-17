const draftEndpoint = "https://token.aitoolbox.xin/v1/chat/completions";
const draftModel = "deepseek-v4.1-flash";
function manuscriptPrompt() {
return [
  diagramInstructions,
  "你是知识视频编辑。把用户提供的整份原稿整理成可审核的中文讲解稿。用户消息是原始素材。",
  "保留所有主要主题、关键事实、数据、公式及讲解顺序。可拆成多段，覆盖全文，不要提前停止。",
  "输出且只输出 JSON 对象，例如 {\"draft\":[{\"title\":\"段落标题\",\"visual\":\"画面要点\",\"script\":\"可直接口播的完整讲解\"}]}。",
  "每段标题不超过 24 字，画面要点不超过 88 字。口播稿应自然完整，不要只写提纲。",
  "每段可加 assets 数组，从 chicken、rabbit、tree、book、apple、ball、clock、drop（水滴）、magnet（磁铁）、leaf（叶片）、pencil（铅笔）、cake（蛋糕）、sun（太阳） 中选最多两种与本段内容直接有关的插图，例如鸡兔同笼选 chicken 和 rabbit。没有合适对象时省略该字段。",
  "visual 只写学生要看的文字，direction 记录图示、对象数量、行列、分组方向、逐步演示动作。制作指令只能写进 direction 或 plan。把阵列的行数和每行数量写清楚。",
  '能直接绘制的图示请提供 plan，例如 {"layout":"array","array":{"rows":3,"columns":4,"direction":"rows","asset":"apple"},"cues":[]}。横着数用 rows，竖着数用 columns，行列数始终描述实物的位置。题目说换方向时要保持原布局。只从原稿提取数值。',
  "其它图示可用 layout 为 steps、compare、formula、trees、animals 或 auto。每页 cues 可摘录最多四组 {at:口播原句片段,focus:画面原句片段} 来安排强调时点。",
  "此阶段不选择模板、不生成视频，也不输出 Markdown 代码块。"
].join("\n");
}

function parseDraft(response) {
  const choice = response.choices?.[0];
  if (choice?.finish_reason === "length") {
    throw new HttpError(502,"模型输出已截断。请缩短原稿后重试。");
  }
  let draft;
  try { draft = JSON.parse(choice?.message?.content).draft; } catch {}
  if (!Array.isArray(draft) || !draft.length || draft.some(item =>
    !item || ["title","visual","script"].some(field => typeof item[field] !== "string" || !item[field].trim()))) {
    throw new HttpError(502,"模型没有返回完整讲解稿，可以重新生成。");
  }
  return draft.map(({title,visual,script,direction,assets,plan}) => {
    const page = lessonText({title:title.trim(),visual:visual.trim(),script:script.trim(),direction});
    const cleanAssets = checkedAssets(assets);
    if (plan) {
      try {
        page.plan = checkedPlan({layout:"auto",cues:[],...(cleanAssets.length && {assets:cleanAssets}),...plan},page,502);
        return page;
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
      }
    }
    if (cleanAssets.length) page.plan = {layout:"auto",cues:[],assets:cleanAssets};
    return page;
  });
}
async function generateDraft(request,user,env) {
  sameOrigin(request);
  const {source,modelId} = await readJson(request);
  if (typeof source !== "string" || !source.trim()) throw new HttpError(400,"请先输入原始稿件。");
  return json({draft:parseDraft(await askTextModel(env,user,modelId,manuscriptPrompt(),source.trim()))});
}

function positiveLimit(value,fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number>0 ? number : fallback;
}
const dailyModelLimit = (env,user) => user.publicGuest ? positiveLimit(env.LESSON_PUBLIC_DAILY_LIMIT,30)
  : positiveLimit(env.LESSON_DAILY_MODEL_LIMIT,null);
const usageOwner = user => user.publicGuest ? publicMemberId : user.id;
async function modelUsageStore(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS lesson_model_usage (
    owner TEXT NOT NULL,day TEXT NOT NULL,requests INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,output_tokens INTEGER NOT NULL DEFAULT 0,
    measured INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,day))`).bind().run();
}
function modelUsageDay() {
  return new Date(Date.now()+8*3600*1000).toISOString().slice(0,10);
}
async function modelUsage(env,user) {
  await modelUsageStore(env.DB);
  const day = modelUsageDay();
  const usage = await env.DB.prepare("SELECT requests,input_tokens,output_tokens,measured FROM lesson_model_usage WHERE owner=? AND day=?")
    .bind(usageOwner(user),day).first();
  return json({day,limit:dailyModelLimit(env,user),...(user.publicGuest && {shared:true}),
    ...(usage || {requests:0,input_tokens:0,output_tokens:0,measured:0})});
}
async function reserveModelCall(env,user) {
  await modelUsageStore(env.DB);
  const limit = dailyModelLimit(env,user) ?? Number.MAX_SAFE_INTEGER;
  const day = modelUsageDay();
  const reserved = await env.DB.prepare(`INSERT INTO lesson_model_usage (owner,day,requests) VALUES (?,?,1)
    ON CONFLICT(owner,day) DO UPDATE SET requests=requests+1
    WHERE requests<? RETURNING requests`).bind(usageOwner(user),day,limit).first();
  if (!reserved) throw new HttpError(429,"今日 AI 模型调用次数已达管理员设置的上限。");
  return day;
}

let publicModelRequests = 0;
async function askTextModel(env,user,modelId,prompt,input,options) {
  if (user.publicGuest && user.actorId) user={...user,id:user.actorId};
  if (!user.publicGuest) return requestTextModel(env,user,modelId,prompt,input,options);
  if (publicModelRequests>=positiveLimit(env.LESSON_PUBLIC_CONCURRENCY,2)) {
    throw new HttpError(429,"公开体验的模型正在处理其他请求，请稍后再试。");
  }
  publicModelRequests++;
  try { return await requestTextModel(env,user,modelId,prompt,input,options); }
  finally { publicModelRequests--; }
}

async function requestTextModel(env,user,modelId,prompt,input,{signal,timeout = AbortSignal.timeout(120_000),allowInvalidResponse = false} = {}) {
  let endpoint = draftEndpoint;
  let modelName = draftModel;
  let headers;
  if (modelId == null) {
    const key = env.DEEPSEEK_API_KEY?.trim();
    if (!key) throw new HttpError(503,"请先在「AI 模型」中添加配置。");
    headers = {"Authorization":"Bearer " + key,"Content-Type":"application/json","Accept":"application/json"};
  } else {
    if (typeof modelId !== "string" || !modelIdPattern.test(modelId)) throw new HttpError(400,"AI 模型无效。");
    const model = await ownedModel(env,user,modelId);
    if (model.options.kind !== "draft") throw new HttpError(400,"请选择 AI 模型。");
    endpoint = modelURL(model.options.endpoint,env.DRAFT_API_ORIGINS || "https://token.aitoolbox.xin").href;
    modelName = model.options.model;
    headers = await modelHeaders(env,user,model);
  }
  const providerSignal = signal ? AbortSignal.any([signal,timeout]) : timeout;
  const failIfInterrupted = () => {
    if (signal?.aborted) throw new HttpError(499,"已取消模型规划。");
    if (signal && timeout.aborted) throw new HttpError(504,"等待模型响应超时。");
  };
  failIfInterrupted();
  const day = await reserveModelCall(env,user);
  failIfInterrupted();
  let response;
  try {
    response = await (env.DRAFT_FETCH || fetch)(endpoint,{
      method:"POST",
      redirect:"error",
      headers,
      signal:providerSignal,
      body:JSON.stringify({
        model:modelName,
        messages:[{role:"system",content:prompt},{role:"user",content:input}],
        response_format:{type:"json_object"},
        max_tokens:16000,
        stream:false
      })
    });
  } catch {
    failIfInterrupted();
    throw new HttpError(502,"DeepSeek 请求失败或超时，可以重新生成。");
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429) throw new HttpError(429,"DeepSeek 请求达到限额，请稍后重试。");
    if ([401,403].includes(response.status)) throw new HttpError(502,"DeepSeek 鉴权失败，请检查服务端 Key 和模型权限。");
    if (response.status === 402) throw new HttpError(502,"DeepSeek 中转账户余额不足。");
    throw new HttpError(502,"DeepSeek 中转接口返回 HTTP " + response.status + "。");
  }
  let payload;
  try { payload = await readJson(response); }
  catch {
    failIfInterrupted();
    if (allowInvalidResponse) return {};
    throw new HttpError(502,"DeepSeek 响应格式无效，可以重新生成。");
  }
  const usage = payload?.usage;
  if ([usage?.prompt_tokens,usage?.completion_tokens].every(n => Number.isSafeInteger(n) && n>=0)) {
    await env.DB.prepare(`UPDATE lesson_model_usage SET input_tokens=input_tokens+?,output_tokens=output_tokens+?,
      measured=measured+1 WHERE owner=? AND day=?`).bind(usage.prompt_tokens,usage.completion_tokens,usageOwner(user),day).run();
  }
  return payload;
}
