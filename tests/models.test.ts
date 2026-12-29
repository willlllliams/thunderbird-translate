/** Reading the models of an AI service (background/models.ts): the request of each service, the fields of its list as its documentation shows them, and the failures as the settings page gets them. */
import { describe, expect, it, vi } from "vitest"
import { buildModelsRequest, parseModels } from "../src/background/models"
import { describeError } from "../src/shared/errors"
import { ENGLISH } from "../src/shared/i18n"
import { isAiProvider, PROVIDER_PRESETS } from "../src/shared/providers"
import { createDefaultSettings, emptyProviderConfig, type ProviderConfig, resolveProviderConfig } from "../src/shared/settings"
import { asFetch, createService, jsonResponse } from "./helpers"

const config = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({ ...emptyProviderConfig(), apiKey: "sk-test", ...over })
const request = (id: string, over: Partial<ProviderConfig> = {}) => buildModelsRequest(resolveProviderConfig(id, config(over)))

describe("the request", () => {
  it.each([
    ["openai", "https://api.openai.com/v1/models"],
    ["anthropic", "https://api.anthropic.com/v1/models?limit=1000"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000"],
    ["deepseek", "https://api.deepseek.com/models"],
    ["xai", "https://api.x.ai/v1/language-models"],
    ["groq", "https://api.groq.com/openai/v1/models"],
    ["openrouter", "https://openrouter.ai/api/v1/models"],
    ["perplexity", "https://api.perplexity.ai/v1/models"],
    ["siliconflow", "https://api.siliconflow.cn/v1/models?sub_type=chat"],
    ["ollama", "http://localhost:11434/v1/models"],
  ])("of %s goes to %s", (id, url) => {
    expect(request(id).url).toBe(url)
  })

  it("goes to the endpoint of the user", () => {
    expect(request("openai", { baseURL: "https://proxy.example/v1/" }).url).toBe("https://proxy.example/v1/models")
    expect(request("custom", { baseURL: "https://llm.example/v1" }).url).toBe("https://llm.example/v1/models")
  })

  it("carries the key as the service takes it, never in the address, and no header without a key", () => {
    expect(request("anthropic").init.headers).toMatchObject({ "x-api-key": "sk-test", "anthropic-version": "2023-06-01" })
    expect(request("gemini").init.headers).toEqual({ "x-goog-api-key": "sk-test" })
    for (const { id } of PROVIDER_PRESETS.filter(isAiProvider)) {
      const { url, init } = request(id, { baseURL: "https://llm.example/v1" })
      expect(url).not.toContain("sk-test")
      expect(JSON.stringify(init.headers)).toContain("sk-test")
      if (id !== "anthropic" && id !== "gemini") expect(init.headers).toEqual({ Authorization: "Bearer sk-test" })
    }
    expect(request("ollama", { apiKey: "" }).init).toEqual({ method: "GET", headers: {} })
  })
})

describe("the list", () => {
  const models = (id: string, json: unknown) => parseModels({ id }, json).map((m) => [m.id, m.vision])

  it("with names only: the names tell which models translate and which read images", () => {
    const data = ["gpt-6-luna", "gpt-10-mini", "gpt-9-mini", "text-embedding-3-large", "whisper-1", "tts-1-hd", "gpt-image-2", "omni-moderation-latest", "gpt-realtime-2", "sora-2", "babbage-002", "davinci-002", "gpt-4o-mini-transcribe"]
    expect(models("openai", { object: "list", data: data.map((id) => ({ id, object: "model", created: 1, owned_by: "openai" })) })).toEqual([
      ["gpt-6-luna", "yes"],
      ["gpt-9-mini", "unknown"],
      ["gpt-10-mini", "unknown"],
    ])
    expect(models("groq", { data: [{ id: "openai/gpt-oss-20b" }, { id: "whisper-large-v3" }, { id: "meta-llama/llama-guard-4-12b" }] })).toEqual([["openai/gpt-oss-20b", "no"]])
  })

  it.each<[string, unknown, [string, string][]]>([
    ["anthropic", { data: [{ type: "model", id: "claude-haiku-5-5", capabilities: { image_input: { supported: true } } }, { type: "model", id: "claude-text", capabilities: { image_input: { supported: false } } }] }, [["claude-haiku-5-5", "yes"], ["claude-text", "no"]]],
    [
      "gemini",
      { models: [{ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent", "countTokens"] }, { name: "models/aqa", supportedGenerationMethods: ["generateAnswer"] }, { name: "models/gemini-3.5-flash-image", supportedGenerationMethods: ["generateContent"] }] },
      [["gemini-3.5-flash-lite", "yes"]],
    ],
    ["deepseek", { data: [{ id: "deepseek-flash", input_modalities: ["text", "image"], output_modalities: ["text"] }, { id: "deepseek-v4-pro", input_modalities: ["text"], output_modalities: ["text"] }, { id: "deepseek-draw", output_modalities: ["image"] }] }, [["deepseek-flash", "yes"], ["deepseek-v4-pro", "no"]]],
    ["xai", { models: [{ id: "grok-4.5", input_modalities: ["text"], output_modalities: ["text"] }] }, [["grok-4.5", "no"]]],
    ["mistral", [{ id: "mistral-small-latest", capabilities: { completion_chat: true, vision: true } }, { id: "mistral-ocr-latest", capabilities: { completion_chat: false, vision: true } }, { id: "ministral-8b-latest", capabilities: { completion_chat: true, vision: false } }], [["ministral-8b-latest", "no"], ["mistral-small-latest", "yes"]]],
    ["openrouter", { data: [{ id: "a/one", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } }, { id: "a/two", architecture: { input_modalities: ["text"], output_modalities: ["image"] } }] }, [["a/one", "yes"]]],
    ["togetherai", [{ id: "Qwen/Qwen3.5-9B", type: "chat" }, { id: "BAAI/bge-large", type: "embedding" }, { id: "org/base-7b", type: "language" }, { id: "org/draw", type: "image" }], [["Qwen/Qwen3.5-9B", "yes"]]],
    ["fireworks", { data: [{ id: "accounts/fireworks/models/a", supports_chat: true, supports_image_input: true }, { id: "accounts/fireworks/models/b", supports_chat: false }] }, [["accounts/fireworks/models/a", "yes"]]],
    ["deepinfra", { data: [{ id: "a/chat", metadata: { tags: ["chat"] } }, { id: "a/vlm", metadata: { tags: ["chat", "vlm"] } }, { id: "a/other", metadata: { tags: ["embed"] } }, { id: "a/bare", metadata: null }] }, [["a/bare", "unknown"], ["a/chat", "no"], ["a/vlm", "yes"]]],
    ["moonshot", { data: [{ id: "kimi-k3", supports_image_in: true }, { id: "kimi-text", supports_image_in: false }] }, [["kimi-k3", "yes"], ["kimi-text", "no"]]],
  ])("of %s: its fields decide", (id, json, expected) => {
    expect(models(id, json)).toEqual(expected)
  })

  it("names a model once, in the order of the names, and leaves out entries without a name", () => {
    expect(models("custom", { data: [{ id: "b-10" }, null, { id: 5 }, {}, "x", { id: "b-9" }, { id: "b-10" }] })).toEqual([
      ["b-9", "unknown"],
      ["b-10", "unknown"],
    ])
    expect(models("custom", { data: [] })).toEqual([])
  })

  it.each([null, "x", {}, { data: "none" }, { error: "no" }])("fails for an answer that is none: %j", (json) => {
    expect(() => parseModels({ id: "openai" }, json)).toThrow(ENGLISH.t("errUnexpectedResponse", ["OpenAI"]))
  })
})

describe("the request of the settings page", () => {
  const service = (fetchFn: unknown, hasOrigin?: () => Promise<boolean>) => createService(createDefaultSettings("en"), { fetchFn: asFetch(fetchFn), i18n: () => ENGLISH, hasOrigin }).service

  it("reads the models with the configuration on the page", async () => {
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => jsonResponse({ data: [{ id: "m-1" }] }))
    expect(await service(fetchFn).listModels("custom", config({ baseURL: "https://llm.example/v1" }))).toEqual([{ id: "m-1", vision: "unknown" }])
    expect(fetchFn.mock.calls[0][0]).toBe("https://llm.example/v1/models")
  })

  it("asks nothing without a key, an endpoint or the permission for the host", async () => {
    const fetchFn = vi.fn()
    await expect(service(fetchFn).listModels("openai", config({ apiKey: " " }))).rejects.toThrow(ENGLISH.t("errApiKeyRequired", ["OpenAI"]))
    await expect(service(fetchFn).listModels("custom", config())).rejects.toThrow(ENGLISH.t("errEndpointRequired", ["OpenAI-compatible"]))
    await expect(service(fetchFn, async () => false).listModels("openai", config())).rejects.toThrow(ENGLISH.t("errHostPermission", ["api.openai.com"]))
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it("describes a refusal with the answer of the service, without the key", async () => {
    const refused = service(async () => jsonResponse({ error: { message: "Incorrect API key provided: sk-test." } }, 401))
    const text = describeError(await refused.listModels("openai", config()).catch((e: unknown) => e), ENGLISH)
    expect(text).toContain("401")
    expect(text).toContain("Incorrect API key provided")
    expect(text).toContain("https://api.openai.com/v1/models")
    expect(text).not.toContain("sk-test")
  })
})
