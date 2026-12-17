export const CATALOG_VERSION = 1;

export function mediaPath(src) {
  if (typeof src !== "string" || !src.trim()) return "";
  const pathname = new URL(src, "https://golova.invalid/").pathname;
  const offset = pathname.indexOf("/memory/");
  return decodeURIComponent(offset >= 0 ? pathname.slice(offset + 8) : pathname).normalize("NFC");
}

export function projectId(slug) {
  return "project:" + slug;
}

export function openCatalog(index, loadDocument) {
  if (index.version !== CATALOG_VERSION || !Array.isArray(index.projects)) {
    throw new Error("Unsupported Golova catalog");
  }

  const projects = new Map(index.projects.map((entry) => [entry.slug, entry]));
  const documents = new Map();
  const pending = new Map();

  async function loadCase(slug) {
    const project = projects.get(slug);
    if (!project?.caseUrl) return null;
    if (documents.has(slug)) {
      const document = documents.get(slug);
      documents.delete(slug);
      documents.set(slug, document);
      return document;
    }
    if (pending.has(slug)) return pending.get(slug);

    const request = Promise.resolve().then(() => loadDocument(project.caseUrl)).then((document) => {
      if (document.version !== CATALOG_VERSION || document.projectId !== projectId(slug)) {
        throw new Error("Invalid catalog document for " + slug);
      }
      const nodes = new Map(document.nodes.map((node) => [node.id, node]));
      const files = new Map(document.files.map((file) => [file.id, file]));
      const outgoing = new Map();
      const incoming = new Map();

      for (const relation of document.relations) {
        if (!outgoing.has(relation.from)) outgoing.set(relation.from, []);
        if (!incoming.has(relation.to)) incoming.set(relation.to, []);
        outgoing.get(relation.from).push(relation);
        incoming.get(relation.to).push(relation);
      }

      const result = {
        nodes,
        files,
        outgoing: (id) => outgoing.get(id) ?? [],
        incoming: (id) => incoming.get(id) ?? [],
        contentItems() {
          function materialize(parentId) {
            return (outgoing.get(parentId) ?? []).filter(({ type }) => type === "contains").map(({ to }) => {
              const node = nodes.get(to);
              const item = structuredClone(node.presentation);
              const depiction = outgoing.get(to)?.find(({ type }) => type === "depicts");
              if (depiction) {
                const src = depiction.sourceVariant || files.get(depiction.to).src;
                if (node.sourceField === "media") item.media.src = src;
                else item.src = src;
              }
              const children = materialize(to);
              if (node.childrenKey) item[node.childrenKey] = children;
              return item;
            });
          }
          return materialize(document.projectId);
        }
      };
      documents.set(slug, result);
      if (documents.size > 8) documents.delete(documents.keys().next().value);
      return result;
    }).finally(() => pending.delete(slug));
    pending.set(slug, request);
    return request;
  }

  return {
    project: (slug) => projects.get(slug),
    projects: index.projects,
    physicalProjects: index.projects.filter(({ physical }) => physical).map(({ slug }) => slug),
    sourcesFor: (slug) => Object.hasOwn(index.sourcesByParent, slug) ? index.sourcesByParent[slug] : [],
    loadCase
  };
}

export async function loadPublishedCatalog(fetcher = fetch) {
  const url = new URL("../../assets/catalog/index.json", import.meta.url);
  url.search = new URL(import.meta.url).search;
  async function read(location) {
    const response = await fetcher(location);
    if (!response.ok) throw new Error("Catalog request failed: " + response.status + " " + location);
    return response.json();
  }
  return openCatalog(await read(url), (path) => read(new URL(path, url)));
}
