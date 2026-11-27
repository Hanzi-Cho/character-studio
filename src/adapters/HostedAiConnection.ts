import { z } from "zod";
import type {
  AiConnection,
  AiStatus,
  KeyProvider,
} from "../application/aiConnection.js";
import type { CommandInterpreter } from "../application/ports.js";
import type { CharacterDocument } from "../domain/character.js";
import { compilePlan, EditPlanSchema } from "../domain/editPlan.js";
import type { ReferenceImage } from "../domain/referenceImages.js";

const SharedStatusSchema = z.object({
  available: z.boolean(),
  model: z.string().max(100),
  message: z.string().max(300),
  expiresAt: z.string().optional(),
});
const ResultSchema = z
  .object({ plan: EditPlanSchema, model: z.string().max(100) })
  .strict();

/** Only inference crosses the network. Each visitor keeps their own document and history. */
export class HostedAiConnection implements AiConnection, CommandInterpreter {
  private enabled = true;
  private generation = 0;
  private pending = new Set<AbortController>();
  private cached?: { at: number; info: NonNullable<AiStatus["shared"]> };
  constructor(
    private personal: AiConnection & CommandInterpreter,
    private endpoint: string,
    private fetcher: typeof fetch = (...args) => fetch(...args),
  ) {
    const url = new URL(endpoint);
    if (
      url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname)
      )
    )
      throw new Error("공용 AI 서버 주소를 확인해 주세요.");
    this.endpoint = endpoint.replace(/\/$/, "");
  }
  private invalidate() {
    this.generation++;
    for (const controller of this.pending) controller.abort();
    this.pending.clear();
  }
  private async sharedStatus(recheckUnavailable = false) {
    if (
      this.cached &&
      Date.now() - this.cached.at < 15_000 &&
      (!recheckUnavailable || this.cached.info.available)
    )
      return this.cached.info;
    let info: NonNullable<AiStatus["shared"]>;
    try {
      const response = await this.fetcher(`${this.endpoint}/status`, {
        credentials: "omit",
        signal: AbortSignal.timeout(8_000),
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      info = SharedStatusSchema.parse(await response.json());
    } catch {
      info = {
        available: false,
        model: "",
        message:
          "공용 AI에 연결하지 못했어요. 잠시 후 다시 시도하거나 내 AI를 연결해 주세요.",
      };
    }
    this.cached = { at: Date.now(), info };
    return info;
  }
  async status(): Promise<AiStatus> {
    const personal = await this.personal.status();
    const shared = await this.sharedStatus();
    return personal.mode !== "none" || !this.enabled || !shared.available
      ? { ...personal, shared }
      : {
          mode: "shared",
          model: shared.model,
          models: [],
          canSignIn: false,
          shared,
        };
  }
  async connectKey(key: string, provider?: KeyProvider) {
    this.invalidate();
    await this.personal.connectKey(key, provider);
    return this.status();
  }
  async selectModel(model: string) {
    this.invalidate();
    await this.personal.selectModel(model);
    return this.status();
  }
  async disconnect() {
    this.invalidate();
    this.enabled = false;
    await this.personal.disconnect();
    return this.status();
  }
  async useShared() {
    this.invalidate();
    await this.personal.disconnect();
    this.enabled = true;
    this.cached = undefined;
    return this.status();
  }
  async interpret(
    text: string,
    document: CharacterDocument,
    images: ReferenceImage[] = [],
  ) {
    const generation = this.generation;
    const personal = await this.personal.status();
    if (generation !== this.generation)
      throw new Error("AI 연결이 바뀌었어요. 편집 요청을 다시 보내 주세요.");
    if (personal.mode !== "none" || !this.enabled)
      return this.personal.interpret(text, document, images);
    if (images.length)
      throw new Error(
        "공용 AI는 텍스트 편집만 지원해요. 이미지를 빼거나 내 AI 연결에서 이미지 지원 AI를 연결해 주세요.",
      );
    // Status checks contain no document or prompt. A deliberate retry may
    // discover a restored service immediately after an unavailable result.
    const shared = await this.sharedStatus(true);
    if (generation !== this.generation)
      throw new Error("AI 연결이 바뀌었어요. 편집 요청을 다시 보내 주세요.");
    if (!shared.available)
      throw new Error(
        shared.message ||
          "공용 AI를 사용할 수 없어요. 추천 예문을 적용할 수 있어요.",
      );
    const controller = new AbortController();
    this.pending.add(controller);
    const started = Date.now();
    try {
      const response = await this.fetcher(`${this.endpoint}/interpret`, {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(100_000),
        ]),
        body: JSON.stringify({
          text,
          document,
          requestId: crypto.randomUUID(),
        }),
      });
      // Bound even a broken/malicious gateway response before parsing it.
      if (!response.body) throw new Error("공용 AI 응답이 비어 있어요.");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 100_000)
            throw new Error("공용 AI 응답이 너무 커서 적용하지 않았어요.");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const body: unknown = JSON.parse(
        new TextDecoder().decode(
          Uint8Array.from(chunks.flatMap((part) => [...part])),
        ),
      );
      if (!response.ok) {
        const error = z
          .object({ error: z.string().min(1).max(300) })
          .safeParse(body);
        throw new Error(
          error.success
            ? error.data.error
            : "공용 AI를 사용할 수 없어요. 모습은 보존했어요.",
        );
      }
      const result = ResultSchema.parse(body);
      if (generation !== this.generation)
        throw new Error("AI 연결이 바뀌어 이전 응답을 적용하지 않았어요.");
      return {
        ...compilePlan(result.plan, document),
        audit: {
          provider: "shared-meta",
          model: result.model,
          durationMs: Date.now() - started,
          plan: result.plan,
        },
      };
    } catch (error) {
      this.cached = undefined;
      if (generation !== this.generation || controller.signal.aborted)
        throw new Error("공용 AI 요청이 취소되었어요. 모습은 보존했어요.");
      if (
        error instanceof Error &&
        !(error instanceof TypeError) &&
        !(error instanceof SyntaxError) &&
        !(error instanceof z.ZodError)
      )
        throw error;
      throw new Error(
        "공용 AI 연결이나 응답을 확인하지 못했어요. 모습은 보존했어요.",
      );
    } finally {
      this.pending.delete(controller);
    }
  }
}
