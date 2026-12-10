// MarsSignUI — the budget sign over the far edge of the sandbox (UI Kit Frame): a message line
// (milestones, game over), score, points until the next unlock, the budget, the
// New game / Retry / Recenter buttons and the map's name. Port of the MoneyManager label +
// Progress sign labels (mapLabel) + the in-world buttons in webxr/src/main.js.
// Public API: setBudget, setScore, setMessage, setMapName, setRealBoard, budgetWorldPosition;
// events onNewGame, onRetry, onRecenter, onMenu (back to the Random Terrain / Real Space choice).
// Must not: hold game state (MarsMain pushes it in).

import Event from "InteractionKit.lspkg/Utils/Event"
import {FlexItem} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem"
import {FlexLayout} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout"
import {
  addButton,
  dynamicText,
  flexColumn,
  flexRow,
  contentHost,
  makeFixedFrame,
  Button,
  FlexAlign,
  FlexJustify,
  Frame,
} from "./UIKitHelpers"

const GOLD = new vec4(1, 0.886, 0.478, 1)
const RED = new vec4(1, 0.42, 0.42, 1)
const SKY = new vec4(0.624, 0.878, 1, 1)
const PALE = new vec4(0.812, 0.914, 1, 1)
const DARK = new vec4(0.106, 0.106, 0.106, 1)
const BUTTON_GAP = 1.2
const MAP_COLOR = new vec4(1, 0.851, 0.722, 1)
/** The height the Main menu row adds to the sign (the row and the column's gap). */
const menuRowHeight = (bs: vec2) => bs.y + 0.6

@component
export class MarsSignUI extends BaseScriptComponent {
  @ui.label('<span style="color: #60A5FA;">MarsSignUI – budget sign with New game / Retry / Recenter</span>')
  @ui.separator
  @ui.group_start("Settings")
  @input
  @hint("Inner width of the sign in cm")
  @widget(new SliderWidget(14, 40, 1))
  width: number = 22

  @input
  @hint("Largest size of the New game / Retry / Recenter buttons in cm (width, height); they shrink to fit the sign")
  buttonSize: vec2 = new vec2(9, 3)
  @ui.group_end
  readonly onNewGame = new Event<void>()
  readonly onRetry = new Event<void>()
  readonly onRecenter = new Event<void>()
  readonly onMenu = new Event<void>()

  private frame: Frame
  private message: Text
  private score: Text
  private until: Text
  private budget: Text
  private recenter: Button
  private retry: Button
  private mapName: Text
  private buttonWidth = 9

  onAwake(): void {
    const w = this.width > 0 ? this.width : 22
    const host = this.getSceneObject()
    this.frame = makeFixedFrame(host)
    const content = contentHost(host)
    const col = flexColumn(content, w, 16.6 + menuRowHeight(this.buttonSize), {gap: 0.6, justify: FlexJustify.Center, align: FlexAlign.Center})
    this.message = dynamicText(col, "", "Callout", w, 2, DARK)
    const bg = this.message.backgroundSettings
    bg.enabled = false
    bg.cornerRadius = 0.3
    bg.margins = Rect.create(0.6, 0.6, 0.25, 0.25)
    this.score = dynamicText(col, "Score: 0", "Headline1", w, 2.2, SKY)
    this.until = dynamicText(col, "", "Caption", w, 1.4, PALE)
    this.budget = dynamicText(col, "Budget: 100", "Title2", w, 3.2, GOLD)
    const bs = this.buttonSize
    // New game (a new map), Retry (the same map), Recenter: as in webxr/src/main.js
    const bw = (this.buttonWidth = Math.min(bs.x, (w - 2 * BUTTON_GAP) / 3))
    const row = flexRow(col, w, bs.y, {gap: BUTTON_GAP, justify: FlexJustify.Center, align: FlexAlign.Center})
    const style = {variant: {shape: "Capsule" as const, style: "Secondary" as const}}
    addButton(row, "New game", bw, bs.y, () => this.onNewGame.invoke(), style)
    this.retry = addButton(row, "Retry", bw, bs.y, () => this.onRetry.invoke(), style).button
    this.recenter = addButton(row, "Recenter", bw, bs.y, () => this.onRecenter.invoke(), style).button
    // Specs only: back to the map choice (Random Terrain / Real Space), on its own row
    const menuRow = flexRow(col, w, bs.y, {justify: FlexJustify.Center, align: FlexAlign.Center})
    addButton(menuRow, "Main menu", Math.min(w, bw * 1.5), bs.y, () => this.onMenu.invoke(), style)
    this.mapName = dynamicText(col, "", "Caption", w, 1.4, MAP_COLOR)
    this.frame.onInitialized.add(() => {
      this.frame.margin = 1.2
      this.frame.innerSize = new vec2(w + 2, 18 + menuRowHeight(bs))
    })
  }

  /**
   * A board on a real surface stays where it is, and New game keeps the same scan: no Recenter
   * and no Retry.
   */
  setRealBoard(real: boolean): void {
    this.showButton(this.recenter, !real)
    this.showButton(this.retry, !real)
  }

  private showButton(b: Button, on: boolean): void {
    const o = b.getSceneObject()
    o.enabled = on
    // a disabled item still takes up its place in the row: collapse it, so the others are centred
    ;(o.getComponent(FlexItem.getTypeName()) as FlexItem).overrideWidth = on ? this.buttonWidth : 0.01
    const row = o.getParent().getComponent(FlexLayout.getTypeName()) as FlexLayout
    row.columnGap = this.retry.getSceneObject().enabled || this.recenter.getSceneObject().enabled ? BUTTON_GAP : 0
    row.markDirty()
  }

  /** The map being played, under the buttons ("Map #4821", the WebXR mapLabel). */
  setMapName(name: string): void {
    this.mapName.text = name
  }

  setBudget(amount: number): void {
    this.budget.text = `Budget: ${amount}`
    this.budget.textFill.color = amount < 0 ? RED : GOLD
  }

  setScore(score: number, untilText: string): void {
    this.score.text = `Score: ${score}`
    this.until.text = untilText
  }

  /** A short message line (milestone in gold, game over in red); null hides it. */
  setMessage(text: string | null, kind: "info" | "over"): void {
    const bg = this.message.backgroundSettings
    if (!text) {
      this.message.text = ""
      bg.enabled = false
      return
    }
    this.message.text = text
    bg.enabled = true
    bg.fill.color = kind === "over" ? new vec4(0.84, 0.23, 0.23, 0.95) : new vec4(1, 0.77, 0, 0.95)
    this.message.textFill.color = kind === "over" ? new vec4(1, 1, 1, 1) : DARK
  }

  /** Where flying scores land. */
  budgetWorldPosition(): vec3 {
    return this.budget.getSceneObject().getTransform().getWorldPosition()
  }
}
