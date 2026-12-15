const modelIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function modelURL(value,allowed) {
  let url;
  try { url = new URL(value); } catch { throw new HttpError(400,"模型地址无效。"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash ||
      !allowed.split(/\s*,\s*/).includes(url.origin)) {
    throw new HttpError(400,"模型地址域名未获服务器授权。");
  }
  return url;
}
async function ownedModel(env,user,id) {
  const row = await env.DB.prepare("SELECT id,config,secret FROM models WHERE id=? AND owner_id=?").bind(id,user.id).first();
  if (!row) throw new HttpError(404,"模型配置不存在。");
  return {...row,options:JSON.parse(row.config)};
}
async function modelHeaders(env,user,model) {
  const headers = new Headers({"Accept":"application/json","Content-Type":"application/json"});
  const {auth,authHeader} = model.options;
  if (auth === "无鉴权") return headers;
  if (!model.secret) throw new HttpError(400,"请先为该模型保存 API Key。");
  if (auth === "自定义请求头" && /^(?:cookie|host|origin|referer|content-|forwarded|x-forwarded-|sec-|cf-|oai-|proxy-)/i.test(authHeader)) {
    throw new HttpError(400,"该请求头不能用于模型鉴权。");
  }
  const key = await reveal(model.secret,user.id,model.id,env);
  try { headers.set(auth === "Bearer Token" ? "Authorization" : authHeader,auth === "Bearer Token" ? "Bearer " + key : key); }
  catch { throw new HttpError(400,"模型鉴权配置无效。"); }
  return headers;
}

