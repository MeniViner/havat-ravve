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
