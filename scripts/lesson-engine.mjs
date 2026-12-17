import {execFile} from "node:child_process";
import {readFile,mkdir,mkdtemp,unlink,rmdir} from "node:fs/promises";
import {homedir,tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {createInterface} from "node:readline";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";

const bundledPython = join(homedir(),".cache","codex-runtimes","codex-primary-runtime","dependencies","python","python.exe");
const localPython = fileURLToPath(new URL("../.venv/Scripts/python.exe",import.meta.url));
const python = process.env.LESSON_PYTHON || (existsSync(localPython) && localPython) || (existsSync(bundledPython) ? bundledPython : "python");
const script = fileURLToPath(new URL("render-lesson.py",import.meta.url));
const productionScript = fileURLToPath(new URL("production-assets.py",import.meta.url));

export function lessonProduction(operation,bytes) {
  return new Promise((resolve,reject) => {
    const child = execFile(python,["-X","utf8",productionScript,operation],{
      windowsHide:true,timeout:20_000,maxBuffer:16_000_000,encoding:"buffer"
    },(error,output) => error ? reject(error) : resolve(output));
    child.stdin.on("error",reject);
    child.stdin.end(bytes);
  });
}

function renderQueue(maxPending) {
  let pending = 0;
  let tail = Promise.resolve();
  return (task,signal) => {
    if (pending>=maxPending) return Promise.resolve({status:429});
    pending++;
    const result = tail.then(() => signal?.aborted ? {status:499} : task());
    tail = result.then(() => {},() => {}).finally(() => {pending--;});
    return result;
  };
}

export function lessonRenderer(cacheRoot) {
  const exportQueue = renderQueue(8);
  const previewQueue = renderQueue(4);
  const progress = new Map();
  function render(lesson,{signal,owner,job,projectId}={}) {
    const key = job ? owner+":"+job : null;
    if (key && progress.has(key)) return Promise.resolve({status:409});
    if (key) progress.set(key,{stage:"queued"});
    let quality;
    const update = value => {
      if (key) progress.set(key,value);
      if (value.quality) quality = value.quality;
    };
    const queue = lesson.preview===undefined && lesson.clip===undefined && lesson.thumbnails===undefined ? exportQueue : previewQueue;
    const result = queue(async () => {
      let cacheDir;
      if (projectId && cacheRoot) {
        cacheDir = join(cacheRoot,createHash("sha256").update(JSON.stringify([owner,projectId])).digest("hex"));
        await mkdir(cacheDir,{recursive:true});
      }
      const workspace = await mkdtemp(join(tmpdir(),"export-lesson-"));
      const output = join(workspace,lesson.audioOnly ? "voice.wav" : lesson.preview===undefined && lesson.thumbnails===undefined ? "lesson.mp4" : "preview.png");
      try {
        await new Promise((resolve,reject) => {
          const child = execFile(python,["-X","utf8",script,output],{
            windowsHide:true,timeout:600000,signal
          },error => error ? reject(error) : resolve());
          createInterface({input:child.stdout}).on("line",line => {
            try { update(JSON.parse(line)); } catch {}
          });
          child.stdin.on("error",() => {});
          child.stdin.end(JSON.stringify(cacheDir ? {...lesson,_cacheDir:cacheDir} : lesson),"utf8");
        });
        return {status:200,file:await readFile(output),quality};
      } catch (error) {
        if (signal?.aborted) return {status:499};
        if (error.code===42) return {status:502};
        if (error.code===43) return {status:422};
        throw error;
      } finally {
        await unlink(output).catch(() => {});
        await rmdir(workspace).catch(() => {});
      }
    },signal);
    return result.finally(() => {
      if (!key) return;
      if (!quality) { progress.delete(key); return; }
      const timeout = setTimeout(() => progress.delete(key),60_000);
      timeout.unref();
    });
  }
  render.progress = (owner,job) => progress.get(owner+":"+job) || {stage:"queued"};
  return render;
}
