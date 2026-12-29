/**
 * The model field of an AI service, of the images and of the summary: its suggestions, and "Read models", which reads
 * the models from the service and offers them in a selector. What one field has read, the others offer as well.
 */

import { h } from "../shared/dom"
import { t } from "../shared/i18n"
import { type ModelInfo, send } from "../shared/messages"
import { getPreset } from "../shared/providers"
import { SUGGESTED_VISION_MODELS } from "../shared/vision"
import { probe, resultBox } from "./probe"
import type { SettingsSession } from "./session"

/** The models read since the page was opened, by service. */
const read = new Map<string, ModelInfo[]>()

/** Draws the fields on the page again, by the id of their input. */
const fields = new Map<string, () => void>()

/** The names a field suggests before a list was read: the models of the preset; for images first the one known to read them. */
const presetModels = (id: string, images: boolean): string[] => [...new Set([...(images && SUGGESTED_VISION_MODELS[id] ? [SUGGESTED_VISION_MODELS[id]] : []), ...getPreset(id)!.models])]

/**
 * Adds the suggestions, the button and the selector to `input`, which takes a model of `service()`, null without one;
 * with `images` it takes the models that read images. A model chosen in the selector goes into the field as if it was
 * typed. Returns the field with its label and what draws it again after a change of the service or the language.
 */
export function modelField(session: SettingsSession, input: HTMLInputElement, service: () => string | null, images = false): { el: HTMLElement; refresh: () => void } {
  const datalist = h("datalist", { id: `${input.id}s` })
  input.setAttribute("list", datalist.id)
  const button = h("button", { type: "button" })
  const select = h("select")
  let box = resultBox()
  const label = input.closest("label")!
  const el = h("div", { className: "field-group" })
  label.replaceWith(el)
  el.append(label, datalist, h("div", { className: "row models" }, button, select), box)

  const offered = (id: string | null) => (id ? read.get(id) : undefined)?.filter((model) => !images || model.vision !== "no")
  /** The selector shows the model of the field when it lists it. */
  const follow = () => {
    select.value = input.value.trim()
    if (select.selectedIndex < 0) select.value = ""
  }
  let shown: string | null = null
  const refresh = () => {
    const id = service()
    if (id !== shown) {
      // What the box says is about the service of its request: an answer still on its way goes with the box.
      const next = resultBox()
      box.replaceWith(next)
      box = next
      button.disabled = false
    }
    shown = id
    const models = offered(id)
    datalist.replaceChildren(...(models?.map((model) => model.id) ?? (id ? presetModels(id, images) : [])).map((value) => h("option", { value })))
    // Azure calls a model by the name of its deployment, which its API does not list.
    button.hidden = !id || id === "azure"
    button.textContent = t("buttonReadModels")
    button.title = t("tipReadModels")
    select.hidden = !models?.length
    select.title = t("tipModelList")
    select.setAttribute("aria-label", t("tipModelList"))
    select.replaceChildren(new Option(t("modelChoose"), ""), ...(models ?? []).map((model) => new Option(model.vision === "yes" ? t("modelReadsImages", [model.id]) : model.id, model.id)))
    follow()
  }
  button.addEventListener("click", () => {
    const id = service()!
    void probe(session, {
      button,
      box,
      id,
      failed: "modelsFailed",
      ask: (config) => send({ type: "listModels", providerId: id, config }),
      done: ({ models }) => {
        read.set(id, models)
        for (const redraw of fields.values()) redraw()
        const count = offered(id)!.length
        return count ? t("modelsRead", [count]) : t("modelsNone")
      },
    })
  })
  select.addEventListener("change", () => {
    if (!select.value) return follow()
    input.value = select.value
    for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }))
  })
  input.addEventListener("input", follow)
  fields.set(input.id, refresh)
  refresh()
  return { el, refresh }
}
