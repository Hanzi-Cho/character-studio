import type { CommandInterpreter } from "../src/application/ports.js";
import type {
  AiConnection,
  AiStatus,
} from "../src/application/aiConnection.js";
import type { CharacterDocument } from "../src/domain/character.js";
import {
  ReferenceImagesSchema,
  type ReferenceImage,
} from "../src/domain/referenceImages.js";
import { compilePlan, EditPlanSchema } from "../src/domain/editPlan.js";
import {
  EDITOR_INSTRUCTIONS,
  outputSchema,
} from "../src/application/editorPrompt.js";

// Official Meta Model API contract, checked 2026-10-31. No arbitrary URL/key forwarding.
// https://dev.meta.ai/docs/api-reference
// https://dev.meta.ai/docs/api-reference/models/schemas
// https://dev.meta.ai/docs/structured-output
const API = "https://api.meta.ai/v1";
const MAX_RESPONSE_BYTES = 1_000_000;
const PUBLIC_JSON_EXAMPLES = `
Return a JSON object with exactly action, message, operations. Never return the schema or a markdown block.
For the request "볼만 연보라색으로", a valid answer is {"action":"edit","message":"볼을 연보라색으로 바꿨어요.","operations":[{"op":"set","key":"cheekColor","value":"#b994e6"}]}.
For "몸과 귀를 #66aa99로 바꿔줘", return separate set operations for bodyColor and earColor, both with value "#66aa99".
For "작고 흰 날개 달아줘", return {"action":"edit","message":"작은 흰 날개를 달았어요.","operations":[{"op":"upsert_part","part":{"id":"wings","label":"작은 흰 날개","kind":"wings","anchor":"back","color":"#ffffff","accentColor":"#ffffff","position":[0,0,0],"rotation":[0,0,0],"scale":[0.65,0.65,0.65],"components":[]}}]}.
The examples demonstrate JSON shape, not default edits. Follow the actual user request, preserving unrelated fields. For an unsupported request, return {"action":"clarify","message":"지원하는 캐릭터 편집을 알려주세요.","operations":[]}.
This public text mode does not reset or replace the entire character or delete all its parts. Tell the user to use the corresponding editor controls for a whole-character change. Do not call tools.`;

function metaError(status: number): Error {
  return new Error(
    status === 401
      ? "Meta API 키가 올바르지 않거나 만료되었어요. 다시 연결해 주세요."
      : status === 403
        ? "이 계정 또는 지역에서 Meta 모델을 사용할 권한이 없어요."
        : status === 429
          ? "Meta 사용 한도에 도달했어요. 크레딧과 계정 한도를 확인해 주세요."
          : status === 400 || status === 404
            ? "선택한 Meta 모델의 Chat Completions·구조화 출력 지원과 접근 권한을 확인해 주세요."
            : "Meta 요청을 완료하지 못했어요. 연결을 확인해 주세요. 모습은 보존했어요.",
  );
}

async function readJson(response: Response): Promise<any> {
  if (!response.body) throw new Error("Meta 응답이 비어 있어요.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES)
        throw new Error("Meta 응답이 너무 커서 적용하지 않았어요.");
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Meta 응답 형식이 올바르지 않아 적용하지 않았어요.");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Local-server-only text interpreter. Credentials never enter the static bundle or stored character. */
export class MetaCommandInterpreter
  implements CommandInterpreter, AiConnection
{
  private key = "";
  private generation = 0;
  private pending = new Set<AbortController>();
  private info: AiStatus = {
    mode: "none",
    model: "",
    models: [],
    canSignIn: false,
  };
  constructor(
    private fetcher: typeof fetch = (...args) => fetch(...args),
    private maxCompletionTokens = 8192,
    private format: "schema" | "public-json" = "schema",
  ) {}

  async status(): Promise<AiStatus> {
    return structuredClone(this.info);
  }

  private invalidate() {
    this.generation++;
    for (const controller of this.pending) controller.abort();
    this.pending.clear();
  }

  private async request(path: string, token: string, body?: unknown) {
    const controller = new AbortController();
    this.pending.add(controller);
    try {
      let response: Response;
      try {
        response = await this.fetcher(`${API}/${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(body === undefined ? 20_000 : 90_000),
          ]),
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        throw new Error(
          controller.signal.aborted
            ? "Meta 요청이 취소되었어요. 모습은 보존했어요."
            : "Meta 연결이 중단되었거나 시간이 초과됐어요. 모습은 보존했어요.",
        );
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw metaError(response.status);
      }
      return await readJson(response);
    } finally {
      this.pending.delete(controller);
    }
  }

  async connectKey(value: string) {
    const key = value.trim();
    if (!key || key.length > 512 || /\s/.test(key))
      throw new Error("Meta Model API 키를 확인해 주세요.");
    this.invalidate();
    this.key = "";
    this.info = { mode: "none", model: "", models: [], canSignIn: false };
    const generation = this.generation;
    const data = await this.request("models", key);
    if (generation !== this.generation)
      throw new Error("Meta 연결이 취소되었어요.");
    if (!Array.isArray(data?.data))
      throw new Error("Meta 모델 목록을 읽지 못했어요.");
    const ids = [
      ...new Set<string>(
        data.data.flatMap((model: any) =>
          typeof model?.id === "string" &&
          model.id.trim() &&
          model.id.length <= 100
            ? [model.id]
            : [],
        ),
      ),
    ];
    if (!ids.length)
      throw new Error("이 계정에서 사용할 Meta 모델을 찾지 못했어요.");
    // Do not guess a model ID or silently choose a chargeable model for the user.
    this.key = key;
    this.info = {
      mode: "meta",
      model: "",
      models: ids.map((id) => ({ id, label: id })),
      canSignIn: false,
    };
    return this.status();
  }

  async selectModel(model: string) {
    if (!this.key || !this.info.models.some((item) => item.id === model))
      throw new Error("이 계정의 Meta 모델 목록에서 선택해 주세요.");
    this.invalidate();
    this.info.model = model;
    return this.status();
  }

  async disconnect() {
    this.invalidate();
    this.key = "";
    this.info = { mode: "none", model: "", models: [], canSignIn: false };
    return this.status();
  }

  async interpret(
    text: string,
    document: CharacterDocument,
    images: ReferenceImage[] = [],
  ) {
    if (ReferenceImagesSchema.parse(images).length)
      throw new Error(
        "Meta 연결은 현재 텍스트 편집만 지원해요. 참고 이미지를 빼거나 이미지 지원 AI로 바꿔 주세요.",
      );
    if (!this.key) throw new Error("먼저 Meta API 키를 연결해 주세요.");
    if (!this.info.model)
      throw new Error(
        "내 AI 연결에서 텍스트 Chat Completions를 지원하는 Meta 모델을 선택해 주세요.",
      );
    const generation = this.generation;
    const model = this.info.model;
    const started = Date.now();
    const data = await this.request("chat/completions", this.key, {
      model,
      messages: [
        {
          role: "system",
          content:
            EDITOR_INSTRUCTIONS +
            (this.format === "public-json" ? PUBLIC_JSON_EXAMPLES : ""),
        },
        {
          role: "user",
          content: `Current character JSON:\n${JSON.stringify(document)}\nUser request JSON:\n${JSON.stringify(text)}`,
        },
      ],
      response_format:
        this.format === "public-json"
          ? { type: "json_object" }
          : {
              type: "json_schema",
              json_schema: {
                name: "character_edit",
                strict: true,
                schema: outputSchema(),
              },
            },
      stream: false,
      store: false,
      max_completion_tokens: this.maxCompletionTokens,
    });
    if (generation !== this.generation)
      throw new Error(
        "AI 연결 또는 모델이 바뀌어 이전 Meta 응답을 적용하지 않았어요.",
      );
    const choice = data?.choices?.[0];
    if (
      choice?.finish_reason !== "stop" ||
      choice?.message?.refusal ||
      choice?.message?.tool_calls?.length
    ) {
      throw new Error(
        "Meta가 편집안을 완성하지 못했어요. 모습은 보존했어요. 요청을 줄이거나 다른 모델을 선택해 주세요.",
      );
    }
    const content = choice?.message?.content;
    if (typeof content !== "string" || !content.trim())
      throw new Error("Meta가 편집 명령을 반환하지 않았어요.");
    let json: unknown;
    try {
      json = JSON.parse(content);
    } catch {
      throw new Error(
        "Meta 편집안의 JSON 형식이 올바르지 않아 적용하지 않았어요.",
      );
    }
    const plan = EditPlanSchema.parse(json);
    return {
      ...compilePlan(plan, document),
      audit: {
        provider: "meta",
        model,
        durationMs: Date.now() - started,
        plan,
      },
    };
  }
}
