// Shrinks a picture in the browser before it is uploaded to the product library: a phone photo is
// several MB, but the library only needs a ~1400px original (sharp enough for a full-width
// catalogue page) and a ~420px thumbnail (for grids and dense catalogue layouts). Both are JPEG.

const FULL_EDGE = 1400;
const THUMB_EDGE = 420;
const MAX_SOURCE_BYTES = 30 * 1024 * 1024;

async function loadBitmap(file: File): Promise<ImageBitmap> {
  if (!file.type.startsWith('image/')) throw new Error(`"${file.name}" is not a picture.`);
  if (file.size > MAX_SOURCE_BYTES) throw new Error(`"${file.name}" is too large (over 30 MB).`);
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(`"${file.name}" could not be read as a picture. Use a JPG or PNG.`);
  }
}

function render(bitmap: ImageBitmap, maxEdge: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height)); // never enlarge
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('This browser cannot resize pictures.'));
  // JPEG has no transparency - a transparent PNG would otherwise turn black.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the picture.'))), 'image/jpeg', quality));
}

export async function makePhotoPair(file: File): Promise<{ photo: Blob; thumb: Blob }> {
  const bitmap = await loadBitmap(file);
  try {
    const [photo, thumb] = await Promise.all([render(bitmap, FULL_EDGE, 0.82), render(bitmap, THUMB_EDGE, 0.8)]);
    return { photo, thumb };
  } finally {
    bitmap.close();
  }
}
