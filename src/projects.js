import { projects as legacyProjects } from "./projects-legacy.js";
import { projectsFromMemory } from "./projects-memory.js?v=20261217-case-zoom-2";

const SOURCE_KEYS = [
  "slug",
  "title",
  "about",
  "types",
  "client",
  "location",
  "year",
  "focusZoom",
  "deepEntryFocusSlug",
  "deepOverviewTitles",
  "introText",
  "detailsText",
  "hasCaseText",
  "moreLabel",
  "moreUrl",
  "contentItems",
  "media"
];

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function pickDefinedSourceFields(project) {
  const out = {};
  for (const key of SOURCE_KEYS) {
    if (hasOwn(project, key) && project[key] !== undefined) {
      if (key === "types" && Array.isArray(project[key])) {
        out[key] = [...project[key]];
      } else if (["media", "contentItems"].includes(key) && Array.isArray(project[key])) {
        out[key] = project[key].map((item) => structuredClone(item));
      } else {
        out[key] = project[key];
      }
    }
  }
  if (!Array.isArray(out.types)) {
    out.types = [];
  }
  return out;
}

const legacyBySlug = new Map(legacyProjects.map((project) => [project.slug, project]));
const mergedProjects = [];

for (const sourceProject of projectsFromMemory) {
  const source = pickDefinedSourceFields(sourceProject);
  const legacy = legacyBySlug.get(source.slug);
  if (
    legacy &&
    typeof source.title === "string" &&
    typeof source.slug === "string" &&
    source.title.trim().toLowerCase() === source.slug.trim().toLowerCase()
  ) {
    delete source.title;
  }
  const merged = legacy ? { ...legacy, ...source } : source;
  if (!Array.isArray(merged.types)) {
    merged.types = [];
  }
  mergedProjects.push(merged);
}

export const projects = mergedProjects;
