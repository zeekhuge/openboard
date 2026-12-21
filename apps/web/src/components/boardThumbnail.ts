/**
 * Turns a stored board preview into a source the browser can display.
 *
 * Previews are stored as raw SVG, which a browser only renders as an image
 * when it is handed a URL: the raw SVG is therefore wrapped in an SVG data
 * URL. A preview stored before that change is already a data URL and is
 * passed through unchanged.
 */
export function toThumbnailImageSource(thumbnail: string): string {
  if (thumbnail.startsWith('data:')) {
    return thumbnail;
  }
  return `data:image/svg+xml;utf8,${encodeURIComponent(thumbnail)}`;
}
