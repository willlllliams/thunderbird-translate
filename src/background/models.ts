/**
 * The models of an AI service, read from the service with the key of the user: GET <endpoint>/models in the format of
 * OpenAI, or the address, the headers and the format the service documents (docs/providers.md, "Reading the list of
 * models"). Whether a model writes text and reads images comes from the fields of its entry; where the service names
 * neither, from the name of the model.
 */

import { LocalizedError } from "../shared/errors"
import type { FetchOptions, RequestSpec } from "../shared/http"
import type { ModelInfo } from "../shared/messages"
import { getPreset } from "../shared/providers"
import type { ResolvedProvider } from "../shared/settings"
import { visionSupport } from "../shared/vision"
import { fetchJson, requireCredentials } from "./translators/common"

/** The services whose list is not at /models. */
const PATHS: Record<string, string> = {
  anthropic: "/models?limit=1000",
  gemini: "/models?pageSize=1000",
  // Only this list names what a model reads and writes.
  xai: "/language-models",
  // The models of the Agent API, which @ai-sdk/perplexity calls.
  perplexity: "/v1/models",
  siliconflow: "/models?sub_type=chat",
}

function headers({ id, apiKey }: ResolvedProvider): Record<string, string> {
  if (!apiKey) return {}
  switch (getPreset(id)!.sdk) {
    case "anthropic":
      return { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }
    case "google":
      return { "x-goog-api-key": apiKey }
    default:
      return { Authorization: `Bearer ${apiKey}` }
  }
}

export const buildModelsRequest = (provider: ResolvedProvider): RequestSpec => ({
  url: `${provider.baseURL}${PATHS[provider.id] ?? "/models"}`,
  init: { method: "GET", headers: headers(provider) },
})

/** An entry of a list, with the fields the services use; each of them may be missing. */
interface ModelEntry {
  id?: unknown
  /** Gemini: "models/<id>". */
  name?: unknown
  /** Together AI: "chat", "embedding", "image"… */
  type?: string
  supportedGenerationMethods?: string[]
  /** Mistral, Anthropic. */
  capabilities?: { completion_chat?: boolean; vision?: boolean; image_input?: { supported?: boolean } } | null
  /** DeepSeek, xAI; OpenRouter in `architecture`. */
  input_modalities?: string[]
  output_modalities?: string[]
  architecture?: { input_modalities?: string[]; output_modalities?: string[] } | null
  /** Fireworks AI. */
  supports_chat?: boolean
  supports_image_input?: boolean
  /** Moonshot. */
  supports_image_in?: boolean
  /** DeepInfra. */
  metadata?: { tags?: string[] } | null
}

/** What the names and the types of models say that write no translation: embeddings, speech, images, video, classifiers, and the models that only complete a text. */
const NO_CHAT = /embed|bge-|minilm|rerank|moderation|guard|whisper|tts|speech|voice|audio|realtime|transcri|asr|paraformer|dall-e|image|imagine|sora|veo|video|flux|diffusion|seedream|seedance|cogview|wan\d|wanx|ocr|davinci|babbage|^(?:language|code) /i

/** Whether the model writes text, as its entry says; true when it does not tell. */
function writesText(m: ModelEntry): boolean {
  const written = m.output_modalities ?? m.architecture?.output_modalities
  return m.capabilities?.completion_chat ?? m.supports_chat ?? m.supportedGenerationMethods?.includes("generateContent") ?? written?.includes("text") ?? m.metadata?.tags?.includes("chat") ?? true
}

/** Whether the entry says that the model reads images; undefined when it does not tell. */
function readsImages(m: ModelEntry): boolean | undefined {
  const read = m.input_modalities ?? m.architecture?.input_modalities
  return m.capabilities?.vision ?? m.capabilities?.image_input?.supported ?? m.supports_image_input ?? m.supports_image_in ?? read?.includes("image") ?? m.metadata?.tags?.some((tag) => tag === "vision" || tag === "vlm")
}

/** The models of an answer that can translate, by name. */
export function parseModels(provider: Pick<ResolvedProvider, "id">, json: unknown): ModelInfo[] {
  const answer = json as { data?: unknown; models?: unknown } | null
  const list = [answer, answer?.data, answer?.models].find(Array.isArray) as (ModelEntry | null)[] | undefined
  if (!list) throw new LocalizedError("errUnexpectedResponse", [getPreset(provider.id)!.name])
  const models = new Map<string, ModelInfo>()
  for (const entry of list) {
    const id = entry?.id ?? entry?.name
    if (!entry || typeof id !== "string") continue
    const name = id.replace(/^models\//, "")
    if (!writesText(entry) || NO_CHAT.test(`${entry.type ?? ""} ${name}`)) continue
    const images = readsImages(entry)
    models.set(name, { id: name, vision: images === undefined ? visionSupport(provider.id, name) : images ? "yes" : "no" })
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }))
}

/** The models `provider` offers for translation. */
export async function listModels(provider: ResolvedProvider, opts: FetchOptions): Promise<ModelInfo[]> {
  const preset = getPreset(provider.id)!
  if (preset.requiresKey) requireCredentials(preset.name, provider)
  if (!provider.baseURL) throw new LocalizedError("errEndpointRequired", [preset.name])
  return parseModels(provider, await fetchJson(opts, buildModelsRequest(provider), preset.name))
}
