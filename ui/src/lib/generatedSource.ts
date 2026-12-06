/** Use the existing server's generated-file input, never an arbitrary remote URL. */
export function generatedSourceFilename(imageUrl: unknown): string | null {
  if (typeof imageUrl !== 'string' || !imageUrl.startsWith('/generated/')) return null;
  try {
    const filename = decodeURIComponent(imageUrl.slice('/generated/'.length));
    if (!filename || /[\\\0?#]/.test(filename) || filename.split('/').some(part => !part || part === '.' || part === '..')) return null;
    return /\.(png|jpe?g|webp)$/i.test(filename) ? filename : null;
  } catch { return null; }
}
