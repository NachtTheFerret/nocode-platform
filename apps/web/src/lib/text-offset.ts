/** A canvas kept for measuring: one for the page. */
let canvas: HTMLCanvasElement | undefined;

/**
 * Where a character of a field stands, from the left of the field, in pixels: its padding and
 * border, the text before it in the field's font, less what the field scrolled sideways. A list of
 * propositions opens there, under the word being typed rather than at the start of the field.
 */
export function offsetInField(field: HTMLInputElement, index: number) {
  const style = getComputedStyle(field);
  canvas ??= document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return 0;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const width = context.measureText(field.value.slice(0, index)).width;
  return (
    parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) + width - field.scrollLeft
  );
}

/**
 * Where a list of `width` pixels opens under a word that starts `offset` pixels into a box of
 * `room` pixels: at the word, moved left as far as it must to stay in the box, never past its start.
 */
export function placeUnder(offset: number, width: number, room: number) {
  return Math.max(0, Math.min(offset, room - width));
}
