import { Embeddable, RenderFormat } from "./renderable.ts";
import { Color, Stylable } from "./stylable.ts";

const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];

const TRACK_DARK: Color = [68, 68, 68];
const TRACK_LIGHT: Color = [205, 205, 205];

/**
 * A horizontal bar filled to `ratio`, with an optional marker at `marker`
 * (both from 0 to 1). In a terminal it is drawn with block characters at an
 * eighth of a cell; HTML gets "#", "_" and "|" for the marker; CSV gets nothing.
 */
export class ProgressBar extends Embeddable {
  constructor(
    public readonly width: number,
    public readonly ratio: number,
    public readonly color: Color,
    public readonly marker?: number,
  ) {
    super();
  }

  override get displayWidth(): number {
    return this.width;
  }

  override render(format: RenderFormat): string {
    const ratio = Number.isFinite(this.ratio) ? Math.min(Math.max(this.ratio, 0), 1) : (this.ratio > 0 ? 1 : 0);
    const eighths = Math.round(ratio * this.width * 8);
    const full = Math.floor(eighths / 8);
    const markerCell = this.marker === undefined ? -1 :
      Math.min(this.width - 1, Math.max(0, Math.floor(this.marker * this.width)));

    if (format.target === "csv") {
      return "";
    }

    if (format.target === "html") {
      let text = "";
      for (let i = 0; i < this.width; i++) {
        text += i === markerCell ? "|" : i < Math.round(ratio * this.width) ? "#" : "_";
      }
      return text;
    }

    const track = format.lightTerminal ? TRACK_LIGHT : TRACK_DARK;
    const markerColor: Color = format.lightTerminal ? "black" : "whiteBright";

    let out = "";
    for (let i = 0; i < this.width; i++) {
      const filled = i < full;
      const partial = i === full ? EIGHTHS[eighths % 8] : "";

      if (i === markerCell) {
        out += new Stylable("│").color(markerColor).bg(filled ? this.color : track).render(format);
      } else if (filled) {
        out += new Stylable("█").color(this.color).render(format);
      } else if (partial) {
        out += new Stylable(partial).color(this.color).bg(track).render(format);
      } else {
        out += new Stylable(" ").bg(track).render(format);
      }
    }
    return out;
  }
}
