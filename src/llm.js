// One "ask the model" layer for both providers. DeepSeek is reached through its
// Anthropic-compatible address, so the same SDK and message format serve both.
import Anthropic from "@anthropic-ai/sdk";
import { PROVIDERS } from "./state.js";

// Claude models that accept server-side refusal fallbacks.
const FALLBACK_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
]);

export class ModelError extends Error {}

// Models sometimes wrap JSON in a code fence or add a sentence around it.
export function parseJsonLoose(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new ModelError("模型没有返回可用的结果，请再试一次。");
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new ModelError("模型返回的结果格式不完整，请再试一次。");
  }
}

function clientFor(settings) {
  const provider = settings.provider;
  const { key } = settings[provider];
  if (!key) throw new ModelError(`还没有填 ${PROVIDERS[provider].label} 的密钥，请到“设置”里填写。`);
  const baseURL = PROVIDERS[provider].baseURL;
  return new Anthropic({ apiKey: key, ...(baseURL ? { baseURL } : {}), dangerouslyAllowBrowser: true });
}

function requestFor(settings, task) {
  const model = settings[settings.provider].model.trim();
  const base = { model, max_tokens: 16000, system: task.system };
  if (settings.provider === "claude") {
    // Claude guarantees the JSON shape through the schema.
    return {
      ...base,
      output_config: { effort: "medium", format: { type: "json_schema", schema: task.schema } },
      messages: [{ role: "user", content: task.user }],
    };
  }
  // DeepSeek gets the shape spelled out in the prompt instead.
  return {
    ...base,
    max_tokens: 8000,
    messages: [{ role: "user", content: `${task.user}\n\nReturn JSON in exactly this shape:\n${task.shape}` }],
  };
}

async function send(client, settings, request) {
  const withFallbacks = settings.provider === "claude" && FALLBACK_MODELS.has(request.model);
  if (!withFallbacks) return client.messages.create(request);
  try {
    return await client.beta.messages.create({
      ...request,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
  } catch (error) {
    // An account without the fallback beta still gets an answer, just without the safety net.
    if (error instanceof Anthropic.BadRequestError) return client.messages.create(request);
    throw error;
  }
}

function explain(error) {
  if (error instanceof ModelError) return error;
  if (error instanceof Anthropic.AuthenticationError) return new ModelError("密钥无效，请到“设置”里检查。");
  if (error instanceof Anthropic.PermissionDeniedError) return new ModelError("这个密钥没有权限使用所选的模型，或当前地区不可用。");
  if (error instanceof Anthropic.NotFoundError) return new ModelError("模型名称不存在，请到“设置”里检查。");
  if (error instanceof Anthropic.RateLimitError) return new ModelError("请求太频繁，请稍等一会儿再试。");
  if (error instanceof Anthropic.APIConnectionError) return new ModelError("连不上模型服务，请检查网络，或到“设置”里切换另一家模型。");
  if (error instanceof Anthropic.APIError) return new ModelError(`模型服务报错（${error.status}）：${error.message}`);
  return new ModelError(`出错了：${error?.message ?? error}`);
}

// Sends one task and returns the parsed JSON object.
export async function ask(settings, task) {
  try {
    const client = clientFor(settings);
    const response = await send(client, settings, requestFor(settings, task));
    if (response.stop_reason === "refusal") throw new ModelError("模型拒绝了这次请求，请换一段素材或换一种说法。");
    if (response.stop_reason === "max_tokens") throw new ModelError("结果太长被截断了，请把素材分成几段再试。");
    const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    return parseJsonLoose(text);
  } catch (error) {
    throw explain(error);
  }
}
