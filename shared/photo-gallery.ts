const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [];

export function galleryPhotos(d: { photo?: unknown; photos?: unknown }): string[] {
  const main = typeof d.photo === 'string' ? d.photo : '';
  return [...new Set([...(main ? [main] : []), ...strings(d.photos)])].slice(0, 6);
}

export function galleryLinks(d: { photo?: unknown; photos?: unknown }): string[] {
  return galleryPhotos(d).filter((photo) => photo.startsWith('https://'));
}

/** Replace just the main photo; clearing it promotes the first remaining photo. */
export function replaceGalleryMain(d: { photo?: unknown; photos?: unknown }, photo: string) {
  const all = galleryPhotos(d);
  const photos = [...new Set([...(photo ? [photo] : []), ...all.slice(1)])].slice(0, 6);
  return { photo: photos[0] || '', photos };
}

// Accepted photo strings are ASCII. Keep space for task notes and Firestore metadata.
const TASK_PHOTO_BUDGET = 850_000;
type TaskPhotoFields = { photo?: unknown; photos?: unknown; donePhoto?: unknown };
const length = (p: unknown) => typeof p === 'string' ? p.length : 0;
const galleryBytes = (d: TaskPhotoFields) => length(d.photo) + strings(d.photos).reduce((n, p) => n + p.length, 0);

export function taskPhotoBudget(d: TaskPhotoFields): boolean {
  return galleryBytes(d) + length(d.donePhoto) <= TASK_PHOTO_BUDGET;
}

// Replacing a completion photo releases the previous one's capacity.
export function taskCompletionPhotoLimit(d: TaskPhotoFields): number {
  return Math.max(0, Math.min(380_000, TASK_PHOTO_BUDGET - galleryBytes(d)));
}
