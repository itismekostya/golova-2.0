export function fileIdFromSource(src) {
  if (typeof src !== "string" || !src.trim()) return "";
  const pathname = new URL(src, "https://golova.invalid/").pathname;
  const folder = pathname.indexOf("/memory/");
  return decodeURIComponent(folder >= 0 ? pathname.slice(folder + "/memory/".length) : pathname).normalize("NFC");
}

export function createFileGraph(projects) {
  const files = new Map();
  const filesBySource = new Map();
  const contentByList = new WeakMap();

  function register(src) {
    const id = fileIdFromSource(src);
    if (!id) return null;
    if (!files.has(id)) files.set(id, Object.freeze({ id, src }));
    const file = files.get(id);
    filesBySource.set(src, file);
    return file;
  }

  function registerContent(items) {
    if (!items?.length || contentByList.has(items)) return;
    const direct = new Map();
    contentByList.set(items, direct);
    for (const item of items) {
      const file = register(item.media?.src || item.src);
      if (file && !direct.has(file.id)) direct.set(file.id, item);
      registerContent(item.contentItems || item.children);
    }
  }

  function registerProject(project) {
    for (const media of project.media || []) register(media.src);
    registerContent(project.contentItems);
  }
  for (const project of projects) registerProject(project);

  return {
    registerProject,
    fileForSource: (src) => filesBySource.get(src) || files.get(fileIdFromSource(src)),
    contentForSource: (items, src) => contentByList.get(items)?.get(filesBySource.get(src)?.id || fileIdFromSource(src))
  };
}
