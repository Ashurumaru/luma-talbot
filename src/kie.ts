import {
  KIE_API_KEY,
  KIE_BASE_URL,
  KIE_TIMEOUT_MS,
  KIE_UPLOAD_BASE_URL,
  KIE_UPLOAD_PATH,
  MODEL_RESOLUTION,
  MODEL_SLUG,
} from "./config";
import { bump, measure } from "./kv";
import * as log from "./log";

/**
 * Весь обмен с kie.ai. Ровно один файл на весь проект — и это не вкусовщина.
 *
 * Контракт провайдера не подтверждён документацией: слаг модели сверен по
 * каталогу, а форма запроса восстановлена по работающему коду. Расхождение
 * ломает не деньги, а модель: `createTask` падает, обработка возвращается сама,
 * человек видит «не получилось запустить». Пока всё, что знает о форме запроса,
 * лежит здесь, чинится это правкой одного файла.
 *
 * Ссылки на селфи в логи не попадают никогда: они открываются вообще без
 * авторизации, и попав в лог Vercel, становятся публичными. Пишутся длина
 * и факт.
 */

function headers(): Record<string, string> {
  if (!KIE_API_KEY) throw new Error("KIE_API_KEY is unset");
  return {
    Authorization: `Bearer ${KIE_API_KEY}`,
    "Content-Type": "application/json",
  };
}

/**
 * Что можно повторить после отказа.
 *
 * `throttle` — только 429. Лимит kie (20 запросов на 10 секунд) отбивает запрос
 * ДО очереди, поэтому повтор не создаст второй задачи. А вот 500 значит «не
 * знаю»: задача могла быть создана, ответ — потерян, и повтор заплатил бы за
 * два кадра. Дешевле вернуть обработку человеку.
 *
 * `always` — запрос идемпотентный: чтение статуса или заливка файла под тем же
 * именем. Повторять безопасно.
 */
type Retry = "never" | "throttle" | "always";

/** kie отвечает 200 даже на ошибку, настоящий код лежит в теле. Смотрим на оба. */
function codeOf(status: number, body: any): number {
  return typeof body?.code === "number" ? body.code : status;
}

function retryable(code: number, mode: Retry): boolean {
  if (mode === "never") return false;
  if (code === 429) return true;
  return mode === "always" && code >= 500;
}

const RETRIES = 2;
/** Пауза перед повтором. Растёт, чтобы не добивать лимит своими же ретраями. */
const BACKOFF_MS = 600;

/**
 * Запрос с потолком ожидания. Без него зависшее соединение держит функцию до
 * платформенного лимита, а с ним человек получает внятный отказ и свою
 * обработку обратно за двадцать секунд.
 */
async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), KIE_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: abort.signal });
  } catch (e) {
    // Причина обрыва в логе должна называться своим именем: «оборвалось само»
    // и «мы не дождались» чинятся по-разному.
    if (abort.signal.aborted) {
      throw new Error(`kie ${url}: нет ответа за ${KIE_TIMEOUT_MS} мс`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function kieFetch(
  path: string,
  init: RequestInit,
  baseUrl = KIE_BASE_URL,
  retry: Retry = "never"
): Promise<any> {
  // Имя запроса без параметров: `?taskId=...` разнёс бы один и тот же вызов
  // на тысячу разных строк в логе и на тысячу счётчиков в KV.
  const name = path.split("?")[0];
  let last = "";

  for (let attempt = 0; ; attempt++) {
    const ms = log.timer();
    const res = await fetchWithTimeout(`${baseUrl}${path}`, init);
    const text = await res.text();
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      log.error("kie.notJson", `${res.status}: ${text.slice(0, 200)}`, { path: name });
      throw new Error(`kie ${path}: не JSON (${res.status}): ${text.slice(0, 300)}`);
    }

    const code = codeOf(res.status, body);
    const took = ms();
    await measure("kie", took);

    if (res.ok && code === 200) {
      log.info("kie.ok", { path: name, ms: took, attempt: attempt + 1 });
      return body;
    }

    // Общий счётчик и счётчик по коду: первый показывает экран здоровья,
    // второй отвечает на вопрос, что именно за отказ.
    await Promise.all([bump("kie_err"), bump(`kie_err_${code}`)]);
    last = `kie ${path}: ${code} ${body.msg ?? ""}`.trim();

    if (attempt >= RETRIES || !retryable(code, retry)) {
      log.error("kie.failed", last, { path: name, code, ms: took, attempt: attempt + 1 });
      throw new Error(last);
    }
    log.warn("kie.retry", { path: name, code, ms: took, attempt: attempt + 1 });
    await new Promise((r) => setTimeout(r, BACKOFF_MS * (attempt + 1) * (attempt + 1)));
  }
}

/**
 * Заливка селфи в хранилище kie.
 *
 * Прямые ссылки Telegram использовать нельзя: в их пути лежит токен бота.
 * Хост заливки не тот же, что у задач генерации, — это отдельный сервис,
 * и оба адреса вынесены в окружение.
 *
 * Возвращённая ссылка живёт около суток и не логируется: она открывается
 * без авторизации.
 */
export async function uploadImage(bytes: Buffer, fileName: string): Promise<string> {
  const body = await kieFetch(
    KIE_UPLOAD_PATH,
    {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        base64Data: bytes.toString("base64"),
        uploadPath: "luma/selfies",
        fileName,
      }),
    },
    KIE_UPLOAD_BASE_URL,
    // Имя файла уникальное, повтор просто перезапишет тот же объект.
    "always"
  );
  const url = body?.data?.downloadUrl ?? body?.data?.url ?? body?.url;
  if (!url) throw new Error("kie upload: нет ссылки на файл");
  log.info("kie.uploaded", { bytes: bytes.length });
  return String(url);
}

/**
 * Ставит задачу в очередь. Синхронно ждать картинку внутри вебхука невозможно:
 * функция живёт тридцать секунд, генерация занимает от пятнадцати до сорока.
 *
 * Модель одна на весь продукт, разрешение одно. Ни то, ни другое на экраны
 * не выносится: человек выбирает эстетику.
 */
export async function createTask(
  prompt: string,
  imageUrl: string,
  callBackUrl: string
): Promise<string> {
  const body = await kieFetch(
    "/api/v1/jobs/createTask",
    {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        model: MODEL_SLUG,
        callBackUrl,
        input: {
          prompt,
          image_urls: [imageUrl],
          resolution: MODEL_RESOLUTION,
        },
      }),
    },
    KIE_BASE_URL,
    "throttle"
  );
  const taskId = body?.data?.taskId ?? body?.data?.task_id;
  if (!taskId) throw new Error("kie createTask: нет taskId");
  return String(taskId);
}

export type TaskState = "waiting" | "queuing" | "generating" | "success" | "fail";

export interface TaskInfo {
  state: TaskState;
  urls: string[];
  failMsg?: string;
}

/** Аварийный добор результата. Страховка, а не основной путь. */
export async function recordInfo(taskId: string): Promise<TaskInfo> {
  const body = await kieFetch(
    `/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,
    { method: "GET", headers: headers() },
    KIE_BASE_URL,
    "always"
  );
  return parseTaskData(body?.data);
}

/**
 * Состояние задачи. Форматов у kie два: jobs API кладёт `state`, а описанный
 * в Webhook Security коллбэк — `callbackType`. Читаем оба: угадывать, какой
 * придёт сегодня, дороже, чем разобрать оба.
 */
function stateOf(data: any): TaskState {
  if (typeof data?.state === "string") return data.state as TaskState;
  const type = String(data?.callbackType ?? "");
  if (type === "task_completed") return "success";
  if (type === "task_failed") return "fail";
  return "waiting";
}

/** Общий разбор для коллбэка и для recordInfo. */
export function parseTaskData(data: any): TaskInfo {
  const failMsg = data?.failMsg ?? data?.fail_msg;
  return {
    state: stateOf(data),
    urls: extractUrls(data),
    failMsg: failMsg ? String(failMsg) : undefined,
  };
}

/**
 * Идентификатор задачи из тела коллбэка. Лежит то в `data.taskId`, то в
 * `data.task_id`, то верхним уровнем — зависит от формата, который kie
 * прислал. Пустая строка значит «это не про задачу».
 */
export function taskIdOf(body: any): string {
  const data = body?.data ?? {};
  const id = data.taskId ?? data.task_id ?? body?.taskId ?? body?.task_id;
  return id ? String(id) : "";
}

/**
 * Ссылки на результат. Архитектура описывает их полем `resultUrls`, jobs API
 * заворачивает то же самое в строку `resultJson`. Разбираем оба: подтверждённой
 * документации у контракта нет, а стоимость ошибки — зависшая задача
 * со списанной обработкой.
 */
function extractUrls(data: any): string[] {
  const direct = data?.resultUrls ?? data?.result_urls;
  if (Array.isArray(direct)) return direct.map(String).filter(Boolean);

  const wrapped = data?.resultJson ?? data?.result_json;
  if (!wrapped) return [];
  let parsed: any = wrapped;
  if (typeof wrapped === "string") {
    try {
      parsed = JSON.parse(wrapped);
    } catch {
      return [];
    }
  }
  const urls = parsed?.resultUrls ?? parsed?.result_urls ?? [];
  return Array.isArray(urls) ? urls.map(String).filter(Boolean) : [];
}
