import { createTextureTransport } from "./kernel/texture-transport.js?v=20261125-color-profile";
import * as ThreeModule from "three";
import { createGraphLabelBatches } from "./graph-label-batches.js?v=20261126-case-diagrams";
import { graphMsdfFontData } from "../assets/fonts/graph-msdf/jetbrains-mono-msdf.js";

const MSDF_TEXT_ATLAS_URL = new URL(
  "../assets/fonts/graph-msdf/jetbrains-mono.png",
  import.meta.url
).href;
const DEFAULT_PIXEL_RATIO_CAP = 1.5;
const DEFAULT_VIEW_PADDING_WORLD = 500;
const DEFAULT_MAX_ITEMS = 10000;
const DEFAULT_DETAIL_TEXTURE_LIMIT = 24;
const DEFAULT_DETAIL_TEXTURE_MIN_SCREEN_PX = 360;
const DEFAULT_DETAIL_TEXTURE_KEEP_FRAMES = 90;
const DEFAULT_MAX_TEXTURE_LONG_EDGE = 2048;
const DEFAULT_DETAIL_TEXTURE_ARRAY_PAGE_LIMIT = 4;
const DEFAULT_DIRECT_TEXTURE_MAX_PARALLEL_LOADS = 1;
const DEFAULT_DETAIL_LOAD_SETTLE_FRAMES = 0;
const DEFAULT_DETAIL_LOAD_PAN_EPS_PX = 8;
const DEFAULT_DETAIL_LOAD_ZOOM_EPS = 0.01;
const DEFAULT_TRANSITION_HOLD_FRAMES = 0;
const DEFAULT_TRANSITION_MAX_ITEMS = 0;
const DEFAULT_TRANSITION_ITEM_CHUNK = 8;
const TEXTURE_ARRAY_MAX_PARALLEL_LOADS = 1;
const DETAIL_TEXTURE_ARRAY_MAX_PARALLEL_LOADS = 1;
const BASE_ATLAS_MAX_PARALLEL_LOADS = 1;
const BASE_ATLAS_RETRY_DELAY_FRAMES = 120;
const BASE_ATLAS_RETRY_LIMIT = 2;
const TEXTURE_ARRAY_RETRY_DELAY_FRAMES = 45;
const TEXTURE_ARRAY_RETRY_LIMIT = 12;

function getThree() {
  return ThreeModule?.WebGLRenderer ? ThreeModule : null;
}

function normalizeSrc(src) {
  return typeof src === "string" && src.trim() ? src.trim() : "";
}

function normalizeScope(scope) {
  return typeof scope === "string" && scope.trim() ? scope.trim() : "";
}

function intersectsBounds(item, bounds) {
  const halfW = Math.max(1, Number(item.width) || 1) * 0.5;
  const halfH = Math.max(1, Number(item.height) || 1) * 0.5;
  const x = Number(item.x) || 0;
  const y = Number(item.y) || 0;
  return (
    x + halfW >= bounds.minX &&
    x - halfW <= bounds.maxX &&
    y + halfH >= bounds.minY &&
    y - halfH <= bounds.maxY
  );
}

function getItemAspectRatio(item) {
  const itemAspect = Number(item?.aspectRatio) || 0;
  if (Number.isFinite(itemAspect) && itemAspect > 0) {
    return itemAspect;
  }
  const width = Math.max(1, Number(item?.width) || 1);
  const height = Math.max(1, Number(item?.height) || 1);
  return width / height;
}

function getContainedSize(item) {
  const boxWidth = Math.max(1, Number(item?.width) || 1);
  const boxHeight = Math.max(1, Number(item?.height) || 1);
  if (item?.fit !== "contain") {
    return { width: boxWidth, height: boxHeight };
  }
  const aspect = getItemAspectRatio(item);
  if (!Number.isFinite(aspect) || aspect <= 0) {
    return { width: boxWidth, height: boxHeight };
  }
  const boxAspect = boxWidth / boxHeight;
  if (aspect >= boxAspect) {
    return {
      width: boxWidth,
      height: boxWidth / aspect
    };
  }
  return {
    width: boxHeight * aspect,
    height: boxHeight
  };
}

function getItemPriority(item, view) {
  if (item?.focused) {
    return -1000000000;
  }
  const safeZoom = Math.max(0.0001, Number(view?.viewZoom) || 1);
  const dx = ((Number(item?.x) || 0) - (Number(view?.viewX) || 0)) * safeZoom;
  const dy = ((Number(item?.y) || 0) - (Number(view?.viewY) || 0)) * safeZoom;
  const distance = Math.hypot(dx, dy);
  const area = Math.max(1, (Number(item?.width) || 1) * (Number(item?.height) || 1) * safeZoom * safeZoom);
  return distance - area * 0.002 + (Number(item?.order) || 0) * 0.0001;
}

function markInstancedAttribute(ThreeLib, attribute) {
  if (attribute?.setUsage && ThreeLib.DynamicDrawUsage) {
    attribute.setUsage(ThreeLib.DynamicDrawUsage);
  }
  return attribute;
}

function getTextureArrayEntriesBySrc(manifest) {
  return manifest?.entries && typeof manifest.entries === "object" ? manifest.entries : {};
}

function getTextureArrayPages(manifest) {
  if (Array.isArray(manifest?.pages)) {
    return manifest.pages
      .map((page, index) => ({
        page: Math.max(0, Math.round(Number(page?.page) || index)),
        src: normalizeSrc(page?.src),
        layers: Math.max(0, Math.round(Number(page?.layers) || 0))
      }))
      .filter((page) => page.src && page.layers > 0);
  }
  if (normalizeSrc(manifest?.src)) {
    return [
      {
        page: 0,
        src: normalizeSrc(manifest.src),
        layers: Math.max(0, Math.round(Number(manifest?.layers) || 0))
      }
    ];
  }
  return [];
}

function getBaseAtlasEntriesBySrc(manifest) {
  return manifest?.entries && typeof manifest.entries === "object" ? manifest.entries : {};
}

function getBaseAtlasPages(manifest) {
  if (!Array.isArray(manifest?.pages)) {
    return [];
  }
  return manifest.pages
    .map((page, index) => {
      const pageValue = Number(page?.page);
      return {
        page: Number.isFinite(pageValue) ? Math.max(0, Math.round(pageValue)) : index,
        src: normalizeSrc(page?.src),
        width: Math.max(1, Math.round(Number(page?.w) || Number(page?.width) || 1)),
        height: Math.max(1, Math.round(Number(page?.h) || Number(page?.height) || 1)),
        entries: Math.max(0, Math.round(Number(page?.entries) || 0))
      };
    })
    .filter((page) => page.src);
}

export function createGraphWebglMediaRenderer({
  stage,
  pixelRatioCap = DEFAULT_PIXEL_RATIO_CAP,
  viewPaddingWorld = DEFAULT_VIEW_PADDING_WORLD,
  textureArrayManifest = null,
  detailTextureArrayManifest = null,
  baseAtlasManifest = null,
  getMemoryProfile = null,
  onTextureLoad = null,
  useTextureTransport = false
} = {}) {
  const ThreeLib = getThree();
  if (!stage || !ThreeLib?.WebGLRenderer) {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.className = "graph-webgl-media";
  canvas.setAttribute("aria-hidden", "true");
  stage.insertBefore(canvas, stage.firstChild);
  stage.classList.add("has-webgl-media");

  const renderer = new ThreeLib.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: true,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "low-power"
  });
  renderer.setClearColor(0x000000, 0);
  renderer.sortObjects = true;
  renderer.outputColorSpace = ThreeLib.SRGBColorSpace;

  const scene = new ThreeLib.Scene();
  const camera = new ThreeLib.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);
  camera.position.set(0, 0, 1000);
  camera.lookAt(0, 0, 0);

  const ktx2Loader = null;
  const textureLoader = ThreeLib.TextureLoader ? new ThreeLib.TextureLoader() : null;
  const textureTransport = useTextureTransport && typeof Worker === "function"
    ? createTextureTransport(ThreeLib, renderer, configureTexture)
    : null;
  let graphContextLost = false;
  let textureTransportFallbacks = 0;

  function loadGraphImage(src, valid, ready, failed) {
    function loadLegacyImage() {
      return textureLoader.load(src, (loaded) => ready(loaded, false), undefined, failed);
    }
    if (!textureTransport) return loadLegacyImage();
    textureTransport.load(src, valid).then((loaded) => ready(loaded, true), (error) => {
      if (valid()) {
        textureTransportFallbacks += 1;
        loadLegacyImage();
      } else {
        failed(error);
      }
    });
    return null;
  }
  const textureArrayEntriesBySrc = getTextureArrayEntriesBySrc(textureArrayManifest);
  const textureArrayPages = getTextureArrayPages(textureArrayManifest);
  const textureArrayPageMetaByIndex = new Map(textureArrayPages.map((page) => [page.page, page]));
  const textureArrayWidth = Math.max(1, Math.round(Number(textureArrayManifest?.width) || 1));
  const textureArrayHeight = Math.max(1, Math.round(Number(textureArrayManifest?.height) || 1));
  const baseAtlasEntriesBySrc = getBaseAtlasEntriesBySrc(baseAtlasManifest);
  const baseAtlasPages = getBaseAtlasPages(baseAtlasManifest);
  const baseAtlasPageMetaByIndex = new Map(baseAtlasPages.map((page) => [page.page, page]));
  const detailTextureArrayEntriesBySrc = getTextureArrayEntriesBySrc(detailTextureArrayManifest);
  const detailTextureArrayPages = getTextureArrayPages(detailTextureArrayManifest);
  const detailTextureArrayPageMetaByIndex = new Map(detailTextureArrayPages.map((page) => [page.page, page]));
  const detailTextureArrayWidth = Math.max(1, Math.round(Number(detailTextureArrayManifest?.width) || 1));
  const detailTextureArrayHeight = Math.max(1, Math.round(Number(detailTextureArrayManifest?.height) || 1));

  const textureArrayEntriesByPage = new Map();
  const textureArrayGroupsByPage = new Map();
  const baseAtlasEntriesByPage = new Map();
  const baseAtlasGroupsByPage = new Map();
  const detailTextureArrayEntriesByPage = new Map();
  const detailTextureArrayGroupsByPage = new Map();
  const directTextureEntriesBySrc = new Map();
  const directTextureGroupsBySrc = new Map();

  let currentPixelRatioCap = Math.max(1, Number(pixelRatioCap) || DEFAULT_PIXEL_RATIO_CAP);
  let currentViewPaddingWorld = Math.max(0, Number(viewPaddingWorld) || DEFAULT_VIEW_PADDING_WORLD);
  let currentMaxItems = DEFAULT_MAX_ITEMS;
  let currentDetailTextureLimit = DEFAULT_DETAIL_TEXTURE_LIMIT;
  let currentDetailTextureMinScreenPx = DEFAULT_DETAIL_TEXTURE_MIN_SCREEN_PX;
  let currentDetailTextureKeepFrames = DEFAULT_DETAIL_TEXTURE_KEEP_FRAMES;
  let currentDetailTextureRequiresFocus = false;
  let currentStrictDetailTextureScope = false;
  let currentMaxTextureLongEdge = DEFAULT_MAX_TEXTURE_LONG_EDGE;
  let currentDetailTextureEnabled = true;
  let currentDetailTextureArrayPageLimit = DEFAULT_DETAIL_TEXTURE_ARRAY_PAGE_LIMIT;
  let currentDirectTextureMaxParallelLoads = DEFAULT_DIRECT_TEXTURE_MAX_PARALLEL_LOADS;
  let currentDetailLoadSettleFrames = DEFAULT_DETAIL_LOAD_SETTLE_FRAMES;
  let currentDetailLoadPanEpsPx = DEFAULT_DETAIL_LOAD_PAN_EPS_PX;
  let currentDetailLoadZoomEps = DEFAULT_DETAIL_LOAD_ZOOM_EPS;
  let currentPreferBaseAtlas = false;
  let currentUseOriginalDetailSources = false;
  let baseAtlasFallbackActive = false;
  let detailLoadHoldUntilFrame = 0;
  let detailFramePending = false;
  let detailLoadSuspendedFrameCount = 0;
  let detailLoadLastPanPx = 0;
  let detailLoadLastZoomDelta = 0;
  let transitionOptionalLoadHoldUntilFrame = 0;
  let transitionMaxItemsUntilFrame = 0;
  let transitionMaxItems = DEFAULT_TRANSITION_MAX_ITEMS;
  let transitionReason = "";
  let transitionReleaseCount = 0;
  let transitionStagedFrameCount = 0;
  let transitionSeedItems = [];
  let transitionSeedStartFrame = 0;
  let transitionItemChunkSize = DEFAULT_TRANSITION_ITEM_CHUNK;
  let transitionTargetVisibleCount = 0;
  let transitionRenderedVisibleCount = 0;

  let renderWidth = 0;
  let renderHeight = 0;
  let renderPixelRatio = 0;
  let frameId = 0;
  let disposed = false;
  let lastView = null;
  let lastHitItems = [];
  const textSpritesByKey = new Map();
  const textAtlasGroupsByKey = new Map();
  const sdfRoundRectByKey = new Map();
  const graphLabelBatches = createGraphLabelBatches(ThreeLib, scene, graphMsdfFontData, () => {
    createdInstancedGroupCount += 1;
  });
  let msdfTextAtlasTexture = null;
  let msdfTextAtlasLoading = false;
  let msdfTextAtlasReady = false;
  let msdfTextAtlasFailed = false;
  let msdfTextAtlasGeneration = 0;
  let renderedTextSprites = 0;
  let renderedTextAtlasInstances = 0;
  let renderedSdfTextItems = 0;
  let renderedBaseInstances = 0;
  let renderedDetailOverlays = 0;
  let graphProgramCompileQueued = false;
  let visibleItemCount = 0;
  let skippedBaseMissingEntryCount = 0;
  let skippedBaseArrayUnavailableCount = 0;
  let optionalLoadSuspendedFrameCount = 0;
  let resizedTextureCount = 0;
  let textureArrayLoadCount = 0;
  let textureArrayLoadErrorCount = 0;
  let baseAtlasLoadCount = 0;
  let baseAtlasLoadErrorCount = 0;
  let detailTextureArrayLoadCount = 0;
  let detailTextureArrayLoadErrorCount = 0;
  let directTextureLoadCount = 0;
  let directTextureLoadErrorCount = 0;
  let disposedTextureCount = 0;
  let disposedMaterialCount = 0;
  let disposedMeshCount = 0;
  let renderListDisposeCount = 0;
  let createdInstancedGroupCount = 0;
  const disposedTextureReasonCounts = {
    qualityLimit: 0,
    megapixelBudget: 0,
    idle: 0,
    hardLimit: 0,
    scope: 0,
    loadError: 0,
    rendererDispose: 0,
    unknown: 0
  };

  function applyMemoryProfile() {
    const profile = typeof getMemoryProfile === "function" ? getMemoryProfile() || {} : {};
    currentPixelRatioCap = Math.max(1, Number(profile.pixelRatioCap) || pixelRatioCap || DEFAULT_PIXEL_RATIO_CAP);
    currentViewPaddingWorld = Math.max(0, Number(profile.viewPaddingWorld) || viewPaddingWorld || DEFAULT_VIEW_PADDING_WORLD);
    currentMaxItems = Math.max(1, Math.round(Number(profile.maxItems) || DEFAULT_MAX_ITEMS));
    currentDetailTextureLimit = Math.max(0, Math.round(Number(profile.detailTextureLimit) || DEFAULT_DETAIL_TEXTURE_LIMIT));
    currentDetailTextureMinScreenPx = Math.max(
      1,
      Math.round(Number(profile.detailTextureMinScreenPx) || DEFAULT_DETAIL_TEXTURE_MIN_SCREEN_PX)
    );
    const profileDetailTextureKeepFrames = Number(profile.detailTextureKeepFrames);
    currentDetailTextureKeepFrames = Math.max(
      0,
      Math.round(
        Number.isFinite(profileDetailTextureKeepFrames)
          ? profileDetailTextureKeepFrames
          : DEFAULT_DETAIL_TEXTURE_KEEP_FRAMES
      )
    );
    currentDetailTextureRequiresFocus = profile.detailTextureRequiresFocus === true;
    currentStrictDetailTextureScope = profile.strictDetailTextureScope === true;
    currentMaxTextureLongEdge = Math.max(
      1,
      Math.round(Number(profile.maxTextureLongEdge) || DEFAULT_MAX_TEXTURE_LONG_EDGE)
    );
    currentDetailTextureEnabled = profile.detailTextureEnabled !== false;
    currentUseOriginalDetailSources = profile.originalDetailSources === true;
    currentDirectTextureMaxParallelLoads = Math.max(
      1,
      Math.round(Number(profile.directTextureMaxParallelLoads) || DEFAULT_DIRECT_TEXTURE_MAX_PARALLEL_LOADS)
    );
    currentDetailLoadSettleFrames = Math.max(
      0,
      Math.round(Number(profile.detailLoadSettleFrames) || DEFAULT_DETAIL_LOAD_SETTLE_FRAMES)
    );
    currentDetailLoadPanEpsPx = Math.max(
      0,
      Number(profile.detailLoadPanEpsPx) || DEFAULT_DETAIL_LOAD_PAN_EPS_PX
    );
    currentDetailLoadZoomEps = Math.max(
      0,
      Number(profile.detailLoadZoomEps) || DEFAULT_DETAIL_LOAD_ZOOM_EPS
    );
    currentPreferBaseAtlas = profile.preferBaseAtlas === true;
    const profileDetailTextureArrayPageLimit = Number(profile.detailTextureArrayPageLimit);
    currentDetailTextureArrayPageLimit = Math.max(
      0,
      Math.round(
        Number.isFinite(profileDetailTextureArrayPageLimit)
          ? profileDetailTextureArrayPageLimit
          : DEFAULT_DETAIL_TEXTURE_ARRAY_PAGE_LIMIT
      )
    );
  }

  function configureTexture(texture) {
    if (!texture) {
      return texture;
    }
    texture.flipY = true;
    texture.generateMipmaps = false;
    texture.minFilter = ThreeLib.LinearFilter;
    texture.magFilter = ThreeLib.LinearFilter;
    texture.wrapS = ThreeLib.ClampToEdgeWrapping;
    texture.wrapT = ThreeLib.ClampToEdgeWrapping;
    texture.colorSpace = ThreeLib.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  function configureTextureArray(texture) {
    if (!texture) {
      return texture;
    }
    texture.generateMipmaps = false;
    texture.minFilter = ThreeLib.LinearMipmapLinearFilter || ThreeLib.LinearFilter;
    texture.magFilter = ThreeLib.LinearFilter;
    texture.wrapS = ThreeLib.ClampToEdgeWrapping;
    texture.wrapT = ThreeLib.ClampToEdgeWrapping;
    texture.colorSpace = ThreeLib.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  function preuploadTexture(texture) {
    if (!texture || disposed || typeof renderer?.initTexture !== "function") {
      return;
    }
    try {
      renderer.initTexture(texture);
    } catch (_error) {
      // initTexture is an optimization only; draw path remains the fallback.
    }
  }

  function canUseTextureArray() {
    return Boolean(
      textureArrayPages.length > 0 &&
        ktx2Loader &&
        renderer.capabilities?.isWebGL2 &&
        ThreeLib.RawShaderMaterial &&
        ThreeLib.GLSL3
    );
  }

  function canUseBaseAtlas() {
    return Boolean(
      baseAtlasPages.length > 0 &&
        Object.keys(baseAtlasEntriesBySrc).length > 0 &&
        textureLoader &&
        ThreeLib.RawShaderMaterial &&
        ThreeLib.GLSL3
    );
  }

  function canUseDirectTextures() {
    return Boolean(textureLoader && ThreeLib.RawShaderMaterial && ThreeLib.GLSL3);
  }

  function canUseDetailTextureArray() {
    return Boolean(
      !currentUseOriginalDetailSources &&
      detailTextureArrayPages.length > 0 &&
        ktx2Loader &&
        renderer.capabilities?.isWebGL2 &&
        ThreeLib.RawShaderMaterial &&
        ThreeLib.GLSL3
    );
  }

  function shouldRetryTextureArrayEntry(entry, { base = false } = {}) {
    if (!entry || entry.loaded || entry.loading || !entry.failed) {
      return false;
    }
    if (base && baseAtlasFallbackActive) {
      return false;
    }
    if ((Number(entry.retryCount) || 0) >= TEXTURE_ARRAY_RETRY_LIMIT) {
      return false;
    }
    return frameId - (Number(entry.failedFrame) || 0) >= TEXTURE_ARRAY_RETRY_DELAY_FRAMES;
  }

  function startTextureArrayPageLoad(entry, pageMeta, entriesByPage, onLoadSuccess, onLoadError) {
    if (!entry || !pageMeta || entry.loaded || entry.loading || disposed) {
      return false;
    }
    entry.loading = true;
    entry.failed = false;
    entry.lastError = "";
    entry.requestedFrame = frameId;
    entry.texture?.dispose?.();
    entry.texture = null;
    const texture = ktx2Loader.load(
      pageMeta.src,
      (loadedTexture) => {
        if (entry.disposed || entriesByPage.get(entry.page) !== entry || disposed) {
          loadedTexture?.dispose?.();
          return;
        }
        entry.texture = configureTextureArray(loadedTexture || texture);
        preuploadTexture(entry.texture);
        entry.loaded = true;
        entry.loading = false;
        entry.failed = false;
        entry.loadedFrame = frameId;
        onLoadSuccess?.(entry, pageMeta);
        scheduleGraphProgramCompile();
        if (!disposed && typeof onTextureLoad === "function") {
          onTextureLoad(pageMeta.src);
        }
      },
      undefined,
      (error) => {
        if (entry.disposed || entriesByPage.get(entry.page) !== entry || disposed) {
          return;
        }
        entry.texture?.dispose?.();
        entry.texture = null;
        entry.loaded = false;
        entry.loading = false;
        entry.failed = true;
        entry.failedFrame = frameId;
        entry.retryCount = (Number(entry.retryCount) || 0) + 1;
        entry.lastError = error?.message || String(error || "load-error");
        onLoadError?.(entry, pageMeta);
        if (!disposed && typeof onTextureLoad === "function") {
          onTextureLoad(pageMeta.src);
        }
      }
    );
    entry.texture = configureTextureArray(texture);
    return true;
  }

  function pumpTextureArrayPageLoads() {
    if (!canUseTextureArray()) {
      return;
    }
    if (currentPreferBaseAtlas && canUseBaseAtlas()) {
      return;
    }
    const entries = Array.from(textureArrayEntriesByPage.values());
    let loadingCount = entries.filter((entry) => entry.loading).length;
    if (loadingCount >= TEXTURE_ARRAY_MAX_PARALLEL_LOADS) {
      return;
    }
    for (const entry of entries.sort((a, b) => a.page - b.page)) {
      if (loadingCount >= TEXTURE_ARRAY_MAX_PARALLEL_LOADS) {
        break;
      }
      if (entry.loaded || entry.loading || (entry.failed && !shouldRetryTextureArrayEntry(entry, { base: true }))) {
        continue;
      }
      const pageMeta = textureArrayPageMetaByIndex.get(entry.page);
      if (
        startTextureArrayPageLoad(
          entry,
          pageMeta,
          textureArrayEntriesByPage,
          (loadedEntry, loadedPageMeta) => {
            textureArrayLoadCount += 1;
            ensureTextureArrayGroup(loadedEntry.page, Math.max(64, loadedPageMeta.layers));
            pumpTextureArrayPageLoads();
          },
          () => {
            textureArrayLoadErrorCount += 1;
            pumpTextureArrayPageLoads();
          }
        )
      ) {
        loadingCount += 1;
      }
    }
  }

  function pumpDetailTextureArrayPageLoads() {
    if (!canUseDetailTextureArray()) {
      return;
    }
    const entries = Array.from(detailTextureArrayEntriesByPage.values());
    let loadingCount = entries.filter((entry) => entry.loading).length;
    if (loadingCount >= DETAIL_TEXTURE_ARRAY_MAX_PARALLEL_LOADS) {
      return;
    }
    for (const entry of entries.sort((a, b) => (b.lastUsedFrame || 0) - (a.lastUsedFrame || 0))) {
      if (loadingCount >= DETAIL_TEXTURE_ARRAY_MAX_PARALLEL_LOADS) {
        break;
      }
      if (entry.loaded || entry.loading || (entry.failed && !shouldRetryTextureArrayEntry(entry))) {
        continue;
      }
      const pageMeta = detailTextureArrayPageMetaByIndex.get(entry.page);
      if (
        startTextureArrayPageLoad(
          entry,
          pageMeta,
          detailTextureArrayEntriesByPage,
          (loadedEntry, loadedPageMeta) => {
            detailTextureArrayLoadCount += 1;
            ensureDetailTextureArrayGroup(loadedEntry.page, Math.max(8, loadedPageMeta.layers));
            pumpDetailTextureArrayPageLoads();
          },
          () => {
            detailTextureArrayLoadErrorCount += 1;
            pumpDetailTextureArrayPageLoads();
          }
        )
      ) {
        loadingCount += 1;
      }
    }
  }

  function ensureTextureArrayPage(pageIndex) {
    if (!canUseTextureArray()) {
      return null;
    }
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const pageMeta = textureArrayPageMetaByIndex.get(safePageIndex);
    if (!pageMeta) {
      return null;
    }
    const existing = textureArrayEntriesByPage.get(safePageIndex);
    if (existing) {
      if (shouldRetryTextureArrayEntry(existing, { base: true })) {
        pumpTextureArrayPageLoads();
      }
      return existing;
    }
    const entry = {
      page: safePageIndex,
      src: pageMeta.src,
      layers: pageMeta.layers,
      texture: null,
      loaded: false,
      loading: false,
      failed: false,
      loadedFrame: 0,
      failedFrame: 0,
      requestedFrame: 0,
      retryCount: 0,
      lastError: ""
    };
    textureArrayEntriesByPage.set(safePageIndex, entry);
    pumpTextureArrayPageLoads();
    return entry;
  }

  function ensureDetailTextureArrayPage(pageIndex) {
    if (!canUseDetailTextureArray()) {
      return null;
    }
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const pageMeta = detailTextureArrayPageMetaByIndex.get(safePageIndex);
    if (!pageMeta) {
      return null;
    }
    const existing = detailTextureArrayEntriesByPage.get(safePageIndex);
    if (existing) {
      existing.lastUsedFrame = frameId;
      if (shouldRetryTextureArrayEntry(existing)) {
        pumpDetailTextureArrayPageLoads();
      }
      return existing;
    }
    const entry = {
      page: safePageIndex,
      src: pageMeta.src,
      layers: pageMeta.layers,
      texture: null,
      loaded: false,
      loading: false,
      failed: false,
      loadedFrame: 0,
      lastUsedFrame: frameId,
      failedFrame: 0,
      requestedFrame: 0,
      retryCount: 0,
      lastError: ""
    };
    detailTextureArrayEntriesByPage.set(safePageIndex, entry);
    pumpDetailTextureArrayPageLoads();
    trimDetailTextureArrayPages(new Set([safePageIndex]));
    return entry;
  }

  function preloadTextureArrayPages() {
    if (!canUseTextureArray()) {
      return false;
    }
    if (currentPreferBaseAtlas && canUseBaseAtlas()) {
      return false;
    }
    let requested = 0;
    for (const page of textureArrayPages) {
      const entry = ensureTextureArrayPage(page.page);
      if (entry && !entry.failed) {
        requested += 1;
      }
    }
    return requested > 0;
  }

  function shouldRetryBaseAtlasEntry(entry) {
    if (!entry || entry.loaded || entry.loading || !entry.failed) {
      return false;
    }
    if ((Number(entry.retryCount) || 0) >= BASE_ATLAS_RETRY_LIMIT) {
      return false;
    }
    return frameId - (Number(entry.failedFrame) || 0) >= BASE_ATLAS_RETRY_DELAY_FRAMES;
  }

  function startBaseAtlasPageLoad(entry, pageMeta) {
    if (!entry || !pageMeta || entry.loaded || entry.loading || disposed || !textureLoader) {
      return false;
    }
    entry.loading = true;
    entry.failed = false;
    entry.lastError = "";
    entry.requestedFrame = frameId;
    entry.texture?.dispose?.();
    entry.texture = null;
    const valid = () => !graphContextLost && !entry.disposed && baseAtlasEntriesByPage.get(entry.page) === entry && !disposed;
    const texture = loadGraphImage(
      pageMeta.src,
      valid,
      (loadedTexture, uploaded) => {
        if (entry.disposed || baseAtlasEntriesByPage.get(entry.page) !== entry || disposed) {
          loadedTexture?.dispose?.();
          return;
        }
        entry.texture = uploaded ? loadedTexture : configureTexture(loadedTexture || texture);
        if (!uploaded) preuploadTexture(entry.texture);
        entry.loaded = true;
        entry.loading = false;
        entry.failed = false;
        entry.loadedFrame = frameId;
        baseAtlasLoadCount += 1;
        ensureBaseAtlasGroup(entry.page, Math.max(64, pageMeta.entries || 64));
        scheduleGraphProgramCompile();
        pumpBaseAtlasPageLoads();
        if (!disposed && typeof onTextureLoad === "function") {
          onTextureLoad(pageMeta.src);
        }
      },
      (error) => {
        if (entry.disposed || baseAtlasEntriesByPage.get(entry.page) !== entry || disposed) {
          return;
        }
        entry.texture?.dispose?.();
        entry.texture = null;
        entry.loaded = false;
        entry.loading = false;
        entry.failed = true;
        entry.failedFrame = frameId;
        entry.retryCount = (Number(entry.retryCount) || 0) + 1;
        entry.lastError = error?.message || String(error || "load-error");
        baseAtlasLoadErrorCount += 1;
        pumpBaseAtlasPageLoads();
        if (!disposed && typeof onTextureLoad === "function") {
          onTextureLoad(pageMeta.src);
        }
      }
    );
    entry.texture = configureTexture(texture);
    return true;
  }

  function pumpBaseAtlasPageLoads() {
    if (!canUseBaseAtlas()) {
      return;
    }
    const entries = Array.from(baseAtlasEntriesByPage.values());
    let loadingCount = entries.filter((entry) => entry.loading).length;
    if (loadingCount >= BASE_ATLAS_MAX_PARALLEL_LOADS) {
      return;
    }
    for (const entry of entries.sort((a, b) => a.page - b.page)) {
      if (loadingCount >= BASE_ATLAS_MAX_PARALLEL_LOADS) {
        break;
      }
      if (entry.loaded || entry.loading || (entry.failed && !shouldRetryBaseAtlasEntry(entry))) {
        continue;
      }
      const pageMeta = baseAtlasPageMetaByIndex.get(entry.page);
      if (startBaseAtlasPageLoad(entry, pageMeta)) {
        loadingCount += 1;
      }
    }
  }

  function ensureBaseAtlasPage(pageIndex) {
    if (!canUseBaseAtlas()) {
      return null;
    }
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const pageMeta = baseAtlasPageMetaByIndex.get(safePageIndex);
    if (!pageMeta) {
      return null;
    }
    const existing = baseAtlasEntriesByPage.get(safePageIndex);
    if (existing) {
      existing.lastUsedFrame = frameId;
      if (shouldRetryBaseAtlasEntry(existing)) {
        pumpBaseAtlasPageLoads();
      }
      return existing;
    }
    const entry = {
      page: safePageIndex,
      src: pageMeta.src,
      width: pageMeta.width,
      height: pageMeta.height,
      texture: null,
      loaded: false,
      loading: false,
      failed: false,
      loadedFrame: 0,
      failedFrame: 0,
      requestedFrame: 0,
      lastUsedFrame: frameId,
      retryCount: 0,
      lastError: ""
    };
    baseAtlasEntriesByPage.set(safePageIndex, entry);
    pumpBaseAtlasPageLoads();
    return entry;
  }

  function trimBaseAtlasPages(activePages) {
    const budget = Math.max(12, activePages.size);
    if (baseAtlasEntriesByPage.size <= budget) return;
    const unused = [...baseAtlasEntriesByPage.values()]
      .filter((entry) => !activePages.has(entry.page))
      .sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
    for (const entry of unused.slice(0, baseAtlasEntriesByPage.size - budget)) {
      entry.disposed = true;
      if (entry.texture) {
        entry.texture.dispose();
        disposedTextureCount += 1;
        disposedTextureReasonCounts.baseAtlasEviction = (disposedTextureReasonCounts.baseAtlasEviction || 0) + 1;
      }
      disposeBaseAtlasGroup(entry.page);
      baseAtlasEntriesByPage.delete(entry.page);
    }
  }

  function startDirectTextureLoad(entry) {
    if (!entry || entry.loaded || entry.loading || disposed || !textureLoader) {
      return false;
    }
    entry.loading = true;
    entry.failed = false;
    entry.lastError = "";
    entry.requestedFrame = frameId;
    entry.texture?.dispose?.();
    entry.texture = null;
    const valid = () => !graphContextLost && !entry.disposed && directTextureEntriesBySrc.get(entry.src) === entry && !disposed;
    const texture = loadGraphImage(
      entry.src,
      valid,
      (loadedTexture, uploaded) => {
        if (entry.disposed || directTextureEntriesBySrc.get(entry.src) !== entry || disposed) {
          loadedTexture?.dispose?.();
          return;
        }
        entry.texture = uploaded ? loadedTexture : configureTexture(loadedTexture || texture);
        if (!uploaded) preuploadTexture(entry.texture);
        entry.loaded = true;
        entry.loading = false;
        entry.failed = false;
        entry.loadedFrame = frameId;
        directTextureLoadCount += 1;
        ensureDirectTextureGroup(entry.src, 1);
        scheduleGraphProgramCompile();
        if (!disposed && typeof onTextureLoad === "function") {
          onTextureLoad(entry.src);
        }
      },
      (error) => {
        if (entry.disposed || directTextureEntriesBySrc.get(entry.src) !== entry || disposed) {
          return;
        }
        entry.texture?.dispose?.();
        entry.texture = null;
        entry.loaded = false;
        entry.loading = false;
        entry.failed = true;
        entry.failedFrame = frameId;
        entry.lastError = error?.message || String(error || "load-error");
        directTextureLoadErrorCount += 1;
        if (!disposed && typeof onTextureLoad === "function") {
          onTextureLoad(entry.src);
        }
      }
    );
    entry.texture = configureTexture(texture);
    return true;
  }

  function pumpDirectTextureLoads() {
    if (!canUseDirectTextures()) {
      return;
    }
    let loadingCount = 0;
    for (const entry of directTextureEntriesBySrc.values()) {
      if (entry.loading) {
        loadingCount += 1;
      }
    }
    if (loadingCount >= currentDirectTextureMaxParallelLoads) {
      return;
    }
    const entries = Array.from(directTextureEntriesBySrc.values()).sort(
      (a, b) => (Number(b.lastUsedFrame) || 0) - (Number(a.lastUsedFrame) || 0)
    );
    for (const entry of entries) {
      if (loadingCount >= currentDirectTextureMaxParallelLoads) {
        break;
      }
      if (entry.loaded || entry.loading || entry.failed) {
        continue;
      }
      if (startDirectTextureLoad(entry)) {
        loadingCount += 1;
      }
    }
  }

  function ensureDirectTextureEntry(src) {
    if (!canUseDirectTextures()) {
      return null;
    }
    const safeSrc = normalizeSrc(src);
    if (!safeSrc) {
      return null;
    }
    const existing = directTextureEntriesBySrc.get(safeSrc);
    if (existing) {
      existing.lastUsedFrame = frameId;
      pumpDirectTextureLoads();
      return existing;
    }
    const entry = {
      src: safeSrc,
      texture: null,
      loaded: false,
      loading: false,
      failed: false,
      loadedFrame: 0,
      failedFrame: 0,
      requestedFrame: 0,
      lastUsedFrame: frameId,
      lastError: ""
    };
    directTextureEntriesBySrc.set(safeSrc, entry);
    pumpDirectTextureLoads();
    return entry;
  }

  function getDirectTextureEntry(src) {
    const safeSrc = normalizeSrc(src);
    if (!safeSrc) {
      return null;
    }
    return directTextureEntriesBySrc.get(safeSrc) || null;
  }

  function preloadBaseAtlasPages() {
    if (!canUseBaseAtlas()) {
      return false;
    }
    let requested = 0;
    for (const page of baseAtlasPages) {
      const entry = ensureBaseAtlasPage(page.page);
      if (entry && !entry.failed) {
        requested += 1;
      }
    }
    return requested > 0;
  }

  function preloadBaseResources() {
    applyMemoryProfile();
    if (currentPreferBaseAtlas && canUseBaseAtlas()) {
      // 512px atlas pages are demand-loaded by visible items. Preloading
      // every page would create a large one-frame GPU spike on mobile.
      return false;
    }
    return preloadTextureArrayPages();
  }

  function resizeRenderer(width, height) {
    const safeWidth = Math.max(1, Math.round(Number(width) || stage.clientWidth || window.innerWidth || 1));
    const safeHeight = Math.max(1, Math.round(Number(height) || stage.clientHeight || window.innerHeight || 1));
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const nextPixelRatio = Math.max(1, Math.min(currentPixelRatioCap, dpr));
    if (safeWidth === renderWidth && safeHeight === renderHeight && nextPixelRatio === renderPixelRatio) {
      return;
    }
    renderWidth = safeWidth;
    renderHeight = safeHeight;
    renderPixelRatio = nextPixelRatio;
    renderer.setPixelRatio(nextPixelRatio);
    renderer.setSize(safeWidth, safeHeight, false);
  }

  function updateCamera({ width, height, viewX, viewY, viewZoom }) {
    const safeZoom = Math.max(0.0001, Number(viewZoom) || 1);
    const halfW = Math.max(1, Number(width) || renderWidth || 1) / (2 * safeZoom);
    const halfH = Math.max(1, Number(height) || renderHeight || 1) / (2 * safeZoom);
    const cameraY = -(Number(viewY) || 0);
    camera.left = (Number(viewX) || 0) - halfW;
    camera.right = (Number(viewX) || 0) + halfW;
    camera.top = cameraY + halfH;
    camera.bottom = cameraY - halfH;
    camera.updateProjectionMatrix();
    return {
      viewBounds: {
        minX: (Number(viewX) || 0) - halfW,
        maxX: (Number(viewX) || 0) + halfW,
        minY: (Number(viewY) || 0) - halfH,
        maxY: (Number(viewY) || 0) + halfH
      },
      paddedBounds: {
        minX: (Number(viewX) || 0) - halfW - currentViewPaddingWorld,
        maxX: (Number(viewX) || 0) + halfW + currentViewPaddingWorld,
        minY: (Number(viewY) || 0) - halfH - currentViewPaddingWorld,
        maxY: (Number(viewY) || 0) + halfH + currentViewPaddingWorld
      }
    };
  }

  function createTextureArrayMaterial(texture) {
    return new ThreeLib.RawShaderMaterial({
      glslVersion: ThreeLib.GLSL3,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        map: { value: texture }
      },
      vertexShader: `
        in vec3 position;
        in vec2 uv;
        in vec2 instanceTranslate;
        in vec2 instanceScale;
        in float instanceRotation;
        in float instanceLayer;
        in vec4 instanceUvRect;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        out vec2 vUv;
        flat out int vLayer;
        void main() {
          vec2 local = position.xy * instanceScale;
          float c = cos(instanceRotation);
          float s = sin(instanceRotation);
          vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
          vUv = mix(instanceUvRect.xy, instanceUvRect.zw, uv);
          vLayer = int(instanceLayer + 0.5);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(instanceTranslate + rotated, position.z, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        precision highp sampler2DArray;
        uniform sampler2DArray map;
        in vec2 vUv;
        flat in int vLayer;
        out vec4 outColor;
        vec3 linearToSrgb(vec3 value) {
          vec3 lo = value * 12.92;
          vec3 hi = pow(max(value, vec3(0.0)), vec3(1.0 / 2.4)) * 1.055 - 0.055;
          return mix(hi, lo, lessThanEqual(value, vec3(0.0031308)));
        }
        void main() {
          vec4 color = texture(map, vec3(vUv.x, 1.0 - vUv.y, float(vLayer)));
          if (color.a < 0.01) {
            discard;
          }
          color.rgb = linearToSrgb(color.rgb);
          outColor = color;
        }
      `
    });
  }

  function createBaseAtlasMaterial(texture) {
    return new ThreeLib.RawShaderMaterial({
      glslVersion: ThreeLib.GLSL3,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        map: { value: texture }
      },
      vertexShader: `
        in vec3 position;
        in vec2 uv;
        in vec2 instanceTranslate;
        in vec2 instanceScale;
        in float instanceRotation;
        in vec4 instanceUvRect;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        out vec2 vUv;
        void main() {
          vec2 local = position.xy * instanceScale;
          float c = cos(instanceRotation);
          float s = sin(instanceRotation);
          vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
          vUv = mix(instanceUvRect.xy, instanceUvRect.zw, uv);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(instanceTranslate + rotated, position.z, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform sampler2D map;
        in vec2 vUv;
        out vec4 outColor;
        vec3 linearToSrgb(vec3 value) {
          vec3 lo = value * 12.92;
          vec3 hi = pow(max(value, vec3(0.0)), vec3(1.0 / 2.4)) * 1.055 - 0.055;
          return mix(hi, lo, lessThanEqual(value, vec3(0.0031308)));
        }
        void main() {
          vec4 color = texture(map, vUv);
          if (color.a < 0.01) {
            discard;
          }
          color.rgb = linearToSrgb(color.rgb);
          outColor = color;
        }
      `
    });
  }

  function createTextAtlasMaterial(texture) {
    return new ThreeLib.RawShaderMaterial({
      glslVersion: ThreeLib.GLSL3,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        map: { value: texture }
      },
      vertexShader: `
        in vec3 position;
        in vec2 uv;
        in vec2 instanceTranslate;
        in vec2 instanceScale;
        in float instanceRotation;
        in vec4 instanceUvRect;
        in float instanceOpacity;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        out vec2 vUv;
        out float vOpacity;
        void main() {
          vec2 local = position.xy * instanceScale;
          float c = cos(instanceRotation);
          float s = sin(instanceRotation);
          vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
          vUv = mix(instanceUvRect.xy, instanceUvRect.zw, uv);
          vOpacity = instanceOpacity;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(instanceTranslate + rotated, position.z, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform sampler2D map;
        in vec2 vUv;
        in float vOpacity;
        out vec4 outColor;
        void main() {
          vec4 color = texture(map, vUv);
          color.a *= vOpacity;
          if (color.a < 0.01) {
            discard;
          }
          outColor = color;
        }
      `
    });
  }

  function createTextureArrayGeometry(capacity) {
    const safeCapacity = Math.max(1, Math.round(Number(capacity) || 1));
    const geometry = new ThreeLib.InstancedBufferGeometry();
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    geometry.setAttribute(
      "position",
      new ThreeLib.BufferAttribute(
        new Float32Array([
          -0.5, -0.5, 0,
          0.5, -0.5, 0,
          -0.5, 0.5, 0,
          0.5, 0.5, 0
        ]),
        3
      )
    );
    geometry.setAttribute(
      "uv",
      new ThreeLib.BufferAttribute(
        new Float32Array([
          0, 0,
          1, 0,
          0, 1,
          1, 1
        ]),
        2
      )
    );
    const translateArray = new Float32Array(safeCapacity * 2);
    const scaleArray = new Float32Array(safeCapacity * 2);
    const rotationArray = new Float32Array(safeCapacity);
    const layerArray = new Float32Array(safeCapacity);
    const uvRectArray = new Float32Array(safeCapacity * 4);
    const translateAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(translateArray, 2)
    );
    const scaleAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(scaleArray, 2)
    );
    const rotationAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(rotationArray, 1)
    );
    const layerAttribute = markInstancedAttribute(ThreeLib, new ThreeLib.InstancedBufferAttribute(layerArray, 1));
    const uvRectAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(uvRectArray, 4)
    );
    geometry.setAttribute("instanceTranslate", translateAttribute);
    geometry.setAttribute("instanceScale", scaleAttribute);
    geometry.setAttribute("instanceRotation", rotationAttribute);
    geometry.setAttribute("instanceLayer", layerAttribute);
    geometry.setAttribute("instanceUvRect", uvRectAttribute);
    geometry.instanceCount = 0;
    geometry.maxInstancedCount = 0;
    return {
      geometry,
      capacity: safeCapacity,
      translateArray,
      scaleArray,
      rotationArray,
      layerArray,
      uvRectArray,
      translateAttribute,
      scaleAttribute,
      rotationAttribute,
      layerAttribute,
      uvRectAttribute
    };
  }

  function createBaseAtlasGeometry(capacity) {
    const safeCapacity = Math.max(1, Math.round(Number(capacity) || 1));
    const geometry = new ThreeLib.InstancedBufferGeometry();
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    geometry.setAttribute(
      "position",
      new ThreeLib.BufferAttribute(
        new Float32Array([
          -0.5, -0.5, 0,
          0.5, -0.5, 0,
          -0.5, 0.5, 0,
          0.5, 0.5, 0
        ]),
        3
      )
    );
    geometry.setAttribute(
      "uv",
      new ThreeLib.BufferAttribute(
        new Float32Array([
          0, 0,
          1, 0,
          0, 1,
          1, 1
        ]),
        2
      )
    );
    const translateArray = new Float32Array(safeCapacity * 2);
    const scaleArray = new Float32Array(safeCapacity * 2);
    const rotationArray = new Float32Array(safeCapacity);
    const uvRectArray = new Float32Array(safeCapacity * 4);
    const translateAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(translateArray, 2)
    );
    const scaleAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(scaleArray, 2)
    );
    const rotationAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(rotationArray, 1)
    );
    const uvRectAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(uvRectArray, 4)
    );
    geometry.setAttribute("instanceTranslate", translateAttribute);
    geometry.setAttribute("instanceScale", scaleAttribute);
    geometry.setAttribute("instanceRotation", rotationAttribute);
    geometry.setAttribute("instanceUvRect", uvRectAttribute);
    geometry.instanceCount = 0;
    geometry.maxInstancedCount = 0;
    return {
      geometry,
      capacity: safeCapacity,
      translateArray,
      scaleArray,
      rotationArray,
      uvRectArray,
      translateAttribute,
      scaleAttribute,
      rotationAttribute,
      uvRectAttribute
    };
  }

  function createTextAtlasGeometry(capacity) {
    const buffers = createBaseAtlasGeometry(capacity);
    const opacityArray = new Float32Array(buffers.capacity);
    const opacityAttribute = markInstancedAttribute(
      ThreeLib,
      new ThreeLib.InstancedBufferAttribute(opacityArray, 1)
    );
    buffers.geometry.setAttribute("instanceOpacity", opacityAttribute);
    return {
      ...buffers,
      opacityArray,
      opacityAttribute
    };
  }

  function ensureTextureArrayGroup(pageIndex, minCapacity) {
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const entry = ensureTextureArrayPage(safePageIndex);
    if (!entry?.loaded || !entry.texture || entry.failed) {
      return null;
    }
    const existingGroup = textureArrayGroupsByPage.get(safePageIndex);
    if (existingGroup && existingGroup.capacity >= minCapacity) {
      return existingGroup;
    }
    if (existingGroup) {
      disposeTextureArrayGroup(safePageIndex);
    }
    const capacity = Math.max(64, Math.ceil(Number(minCapacity) || 1));
    const buffers = createTextureArrayGeometry(capacity);
    const material = createTextureArrayMaterial(entry.texture);
    const mesh = new ThreeLib.Mesh(buffers.geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 0;
    mesh.visible = false;
    scene.add(mesh);
    const group = {
      page: safePageIndex,
      mesh,
      material,
      count: 0,
      ...buffers
    };
    textureArrayGroupsByPage.set(safePageIndex, group);
    createdInstancedGroupCount += 1;
    scheduleGraphProgramCompile();
    return group;
  }

  function ensureBaseAtlasGroup(pageIndex, minCapacity) {
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const entry = ensureBaseAtlasPage(safePageIndex);
    if (!entry?.loaded || !entry.texture || entry.failed) {
      return null;
    }
    const existingGroup = baseAtlasGroupsByPage.get(safePageIndex);
    if (existingGroup && existingGroup.capacity >= minCapacity) {
      return existingGroup;
    }
    if (existingGroup) {
      disposeBaseAtlasGroup(safePageIndex);
    }
    const capacity = Math.max(64, Math.ceil(Number(minCapacity) || 1));
    const buffers = createBaseAtlasGeometry(capacity);
    const material = createBaseAtlasMaterial(entry.texture);
    const mesh = new ThreeLib.Mesh(buffers.geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 0;
    mesh.visible = false;
    scene.add(mesh);
    const group = {
      page: safePageIndex,
      mesh,
      material,
      count: 0,
      ...buffers
    };
    baseAtlasGroupsByPage.set(safePageIndex, group);
    createdInstancedGroupCount += 1;
    scheduleGraphProgramCompile();
    return group;
  }

  function ensureDirectTextureGroup(src, minCapacity) {
    const safeSrc = normalizeSrc(src);
    const entry = ensureDirectTextureEntry(safeSrc);
    if (!entry?.loaded || !entry.texture || entry.failed) {
      return null;
    }
    const existingGroup = directTextureGroupsBySrc.get(safeSrc);
    if (existingGroup && existingGroup.capacity >= minCapacity) {
      return existingGroup;
    }
    if (existingGroup) {
      disposeDirectTextureGroup(safeSrc);
    }
    const capacity = Math.max(1, Math.ceil(Number(minCapacity) || 1));
    const buffers = createBaseAtlasGeometry(capacity);
    const material = createBaseAtlasMaterial(entry.texture);
    const mesh = new ThreeLib.Mesh(buffers.geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    mesh.visible = false;
    scene.add(mesh);
    const group = {
      src: safeSrc,
      mesh,
      material,
      count: 0,
      ...buffers
    };
    directTextureGroupsBySrc.set(safeSrc, group);
    createdInstancedGroupCount += 1;
    scheduleGraphProgramCompile();
    return group;
  }

  function ensureDetailTextureArrayGroup(pageIndex, minCapacity) {
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const entry = ensureDetailTextureArrayPage(safePageIndex);
    if (!entry?.loaded || !entry.texture || entry.failed) {
      return null;
    }
    const existingGroup = detailTextureArrayGroupsByPage.get(safePageIndex);
    if (existingGroup && existingGroup.capacity >= minCapacity) {
      return existingGroup;
    }
    if (existingGroup) {
      disposeDetailTextureArrayGroup(safePageIndex);
    }
    const capacity = Math.max(8, Math.ceil(Number(minCapacity) || 1));
    const buffers = createTextureArrayGeometry(capacity);
    const material = createTextureArrayMaterial(entry.texture);
    const mesh = new ThreeLib.Mesh(buffers.geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    mesh.visible = false;
    scene.add(mesh);
    const group = {
      page: safePageIndex,
      mesh,
      material,
      count: 0,
      ...buffers
    };
    detailTextureArrayGroupsByPage.set(safePageIndex, group);
    createdInstancedGroupCount += 1;
    scheduleGraphProgramCompile();
    return group;
  }

  function scheduleGraphProgramCompile() {
    if (graphProgramCompileQueued || typeof renderer.compileAsync !== "function") {
      return;
    }
    graphProgramCompileQueued = true;
    renderer
      .compileAsync(scene, camera)
      .catch(() => {})
      .finally(() => {
        graphProgramCompileQueued = false;
      });
  }

  function disposeTextureArrayGroup(pageIndex) {
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const group = textureArrayGroupsByPage.get(safePageIndex);
    if (!group) {
      return;
    }
    scene.remove(group.mesh);
    group.geometry?.dispose?.();
    group.material?.dispose?.();
    disposedMaterialCount += group.material ? 1 : 0;
    disposedMeshCount += 1;
    textureArrayGroupsByPage.delete(safePageIndex);
  }

  function disposeDetailTextureArrayGroup(pageIndex) {
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const group = detailTextureArrayGroupsByPage.get(safePageIndex);
    if (!group) {
      return;
    }
    scene.remove(group.mesh);
    group.geometry?.dispose?.();
    group.material?.dispose?.();
    disposedMaterialCount += group.material ? 1 : 0;
    disposedMeshCount += 1;
    detailTextureArrayGroupsByPage.delete(safePageIndex);
  }

  function disposeBaseAtlasGroup(pageIndex) {
    const safePageIndex = Math.max(0, Math.round(Number(pageIndex) || 0));
    const group = baseAtlasGroupsByPage.get(safePageIndex);
    if (!group) {
      return;
    }
    scene.remove(group.mesh);
    group.geometry?.dispose?.();
    group.material?.dispose?.();
    disposedMaterialCount += group.material ? 1 : 0;
    disposedMeshCount += 1;
    baseAtlasGroupsByPage.delete(safePageIndex);
  }

  function disposeDirectTextureGroup(src) {
    const safeSrc = normalizeSrc(src);
    const group = directTextureGroupsBySrc.get(safeSrc);
    if (!group) {
      return;
    }
    scene.remove(group.mesh);
    group.geometry?.dispose?.();
    group.material?.dispose?.();
    disposedMaterialCount += group.material ? 1 : 0;
    disposedMeshCount += 1;
    directTextureGroupsBySrc.delete(safeSrc);
  }

  function disposeTextureArrayGroups() {
    for (const pageIndex of Array.from(textureArrayGroupsByPage.keys())) {
      disposeTextureArrayGroup(pageIndex);
    }
  }

  function disposeBaseAtlasGroups() {
    for (const pageIndex of Array.from(baseAtlasGroupsByPage.keys())) {
      disposeBaseAtlasGroup(pageIndex);
    }
  }

  function disposeDetailTextureArrayGroups() {
    for (const pageIndex of Array.from(detailTextureArrayGroupsByPage.keys())) {
      disposeDetailTextureArrayGroup(pageIndex);
    }
  }

  function disposeDirectTextureGroups() {
    for (const src of Array.from(directTextureGroupsBySrc.keys())) {
      disposeDirectTextureGroup(src);
    }
  }

  function resetTextureArrayGroups() {
    for (const group of textureArrayGroupsByPage.values()) {
      group.count = 0;
      group.mesh.visible = false;
      group.geometry.instanceCount = 0;
      group.geometry.maxInstancedCount = 0;
    }
  }

  function resetBaseAtlasGroups() {
    for (const group of baseAtlasGroupsByPage.values()) {
      group.count = 0;
      group.mesh.visible = false;
      group.geometry.instanceCount = 0;
      group.geometry.maxInstancedCount = 0;
    }
  }

  function resetDetailTextureArrayGroups() {
    for (const group of detailTextureArrayGroupsByPage.values()) {
      group.count = 0;
      group.mesh.visible = false;
      group.geometry.instanceCount = 0;
      group.geometry.maxInstancedCount = 0;
    }
  }

  function resetDirectTextureGroups() {
    for (const group of directTextureGroupsBySrc.values()) {
      group.count = 0;
      group.mesh.visible = false;
      group.geometry.instanceCount = 0;
      group.geometry.maxInstancedCount = 0;
    }
  }

  function setTextureArrayGroupCount(group, count) {
    const safeCount = Math.max(0, Math.min(group.capacity, Math.round(Number(count) || 0)));
    group.count = safeCount;
    group.mesh.visible = safeCount > 0;
    group.geometry.instanceCount = safeCount;
    group.geometry.maxInstancedCount = safeCount;
    group.translateAttribute.needsUpdate = true;
    group.scaleAttribute.needsUpdate = true;
    group.rotationAttribute.needsUpdate = true;
    group.layerAttribute.needsUpdate = true;
    group.uvRectAttribute.needsUpdate = true;
  }

  function setBaseAtlasGroupCount(group, count) {
    const safeCount = Math.max(0, Math.min(group.capacity, Math.round(Number(count) || 0)));
    group.count = safeCount;
    group.mesh.visible = safeCount > 0;
    group.geometry.instanceCount = safeCount;
    group.geometry.maxInstancedCount = safeCount;
    group.translateAttribute.needsUpdate = true;
    group.scaleAttribute.needsUpdate = true;
    group.rotationAttribute.needsUpdate = true;
    group.uvRectAttribute.needsUpdate = true;
  }

  function ensureTextSprite(key) {
    const safeKey = normalizeSrc(key) || `text:${textSpritesByKey.size}`;
    const existing = textSpritesByKey.get(safeKey);
    if (existing) {
      return existing;
    }
    const material = new ThreeLib.SpriteMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const sprite = new ThreeLib.Sprite(material);
    sprite.center.set(0.5, 0.5);
    sprite.renderOrder = 80;
    sprite.frustumCulled = false;
    scene.add(sprite);
    const record = {
      sprite,
      material,
      textureKey: "",
      usedFrame: 0
    };
    textSpritesByKey.set(safeKey, record);
    return record;
  }

  function ensureTextAtlasGroup(key, texture, minCapacity) {
    const safeKey = normalizeSrc(key) || normalizeSrc(texture?.uuid) || `text-atlas:${textAtlasGroupsByKey.size}`;
    const existing = textAtlasGroupsByKey.get(safeKey);
    if (existing && existing.capacity >= minCapacity && existing.material?.uniforms?.map?.value === texture) {
      return existing;
    }
    if (existing) {
      disposeTextAtlasGroup(safeKey);
    }
    const capacity = Math.max(32, Math.ceil(Number(minCapacity) || 1));
    const buffers = createTextAtlasGeometry(capacity);
    const material = createTextAtlasMaterial(texture);
    const mesh = new ThreeLib.Mesh(buffers.geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 80;
    mesh.visible = false;
    scene.add(mesh);
    const group = {
      key: safeKey,
      mesh,
      material,
      count: 0,
      ...buffers
    };
    textAtlasGroupsByKey.set(safeKey, group);
    createdInstancedGroupCount += 1;
    scheduleGraphProgramCompile();
    return group;
  }

  function disposeTextAtlasGroup(key) {
    const safeKey = normalizeSrc(key);
    const group = textAtlasGroupsByKey.get(safeKey);
    if (!group) {
      return;
    }
    scene.remove(group.mesh);
    group.geometry?.dispose?.();
    group.material?.dispose?.();
    disposedMaterialCount += group.material ? 1 : 0;
    disposedMeshCount += 1;
    textAtlasGroupsByKey.delete(safeKey);
  }

  function disposeTextAtlasGroups() {
    for (const key of Array.from(textAtlasGroupsByKey.keys())) {
      disposeTextAtlasGroup(key);
    }
    renderedTextAtlasInstances = 0;
  }

  function resetTextAtlasGroups() {
    for (const group of textAtlasGroupsByKey.values()) {
      group.count = 0;
      group.mesh.visible = false;
      group.geometry.instanceCount = 0;
      group.geometry.maxInstancedCount = 0;
    }
  }

  function setTextAtlasGroupCount(group, count) {
    const safeCount = Math.max(0, Math.min(group.capacity, Math.round(Number(count) || 0)));
    group.count = safeCount;
    group.mesh.visible = safeCount > 0;
    group.geometry.instanceCount = safeCount;
    group.geometry.maxInstancedCount = safeCount;
    group.translateAttribute.needsUpdate = true;
    group.scaleAttribute.needsUpdate = true;
    group.rotationAttribute.needsUpdate = true;
    group.uvRectAttribute.needsUpdate = true;
    group.opacityAttribute.needsUpdate = true;
  }

  function normalizeHexColor(value, fallback = 0x000000) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim()) {
      const raw = value.trim();
      const hex = raw.startsWith("#") ? raw.slice(1) : raw;
      const parsed = Number.parseInt(hex, 16);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return fallback;
  }

  function ensureMsdfTextAtlasTexture() {
    if (msdfTextAtlasReady || msdfTextAtlasLoading || msdfTextAtlasFailed) {
      return;
    }
    if (!textureLoader) {
      msdfTextAtlasFailed = true;
      return;
    }
    msdfTextAtlasLoading = true;
    const generation = msdfTextAtlasGeneration;
    textureLoader.load(
      MSDF_TEXT_ATLAS_URL,
      (texture) => {
        if (disposed || generation !== msdfTextAtlasGeneration) {
          texture.dispose();
          return;
        }
        texture.flipY = false;
        texture.generateMipmaps = false;
        texture.minFilter = ThreeLib.LinearFilter;
        texture.magFilter = ThreeLib.LinearFilter;
        if ("colorSpace" in texture && ThreeLib.NoColorSpace) {
          texture.colorSpace = ThreeLib.NoColorSpace;
        }
        texture.needsUpdate = true;
        msdfTextAtlasTexture = texture;
        msdfTextAtlasReady = true;
        msdfTextAtlasLoading = false;
        onTextureLoad?.(MSDF_TEXT_ATLAS_URL);
      },
      undefined,
      () => {
        if (generation !== msdfTextAtlasGeneration) return;
        msdfTextAtlasFailed = true;
        msdfTextAtlasLoading = false;
      }
    );
  }

  function createRoundedRectGeometry(width, height, radius) {
    const safeWidth = Math.max(0.0001, Number(width) || 0.0001);
    const safeHeight = Math.max(0.0001, Number(height) || 0.0001);
    const safeRadius = Math.max(
      0,
      Math.min(Math.min(safeWidth, safeHeight) * 0.5, Number(radius) || 0)
    );
    const halfW = safeWidth * 0.5;
    const halfH = safeHeight * 0.5;
    const shape = new ThreeLib.Shape();
    shape.moveTo(-halfW + safeRadius, -halfH);
    shape.lineTo(halfW - safeRadius, -halfH);
    shape.quadraticCurveTo(halfW, -halfH, halfW, -halfH + safeRadius);
    shape.lineTo(halfW, halfH - safeRadius);
    shape.quadraticCurveTo(halfW, halfH, halfW - safeRadius, halfH);
    shape.lineTo(-halfW + safeRadius, halfH);
    shape.quadraticCurveTo(-halfW, halfH, -halfW, halfH - safeRadius);
    shape.lineTo(-halfW, -halfH + safeRadius);
    shape.quadraticCurveTo(-halfW, -halfH, -halfW + safeRadius, -halfH);
    return new ThreeLib.ShapeGeometry(shape);
  }

  function ensureSdfRoundRect(key) {
    const safeKey = normalizeSrc(key) || `sdf-round-rect:${sdfRoundRectByKey.size}`;
    const existing = sdfRoundRectByKey.get(safeKey);
    if (existing) {
      return existing;
    }
    const material = new ThreeLib.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 1,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const geometry = createRoundedRectGeometry(1, 1, 0.25);
    const mesh = new ThreeLib.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 78;
    mesh.visible = false;
    scene.add(mesh);
    const record = {
      mesh,
      material,
      geometry,
      width: 1,
      height: 1,
      radius: 0.25,
      used: false
    };
    sdfRoundRectByKey.set(safeKey, record);
    createdInstancedGroupCount += 1;
    return record;
  }

  function updateSdfTextItems(textItems) {
    const items = Array.isArray(textItems) ? textItems : [];
    if (items.some((item) => item?.kind === "sdfText")) {
      ensureMsdfTextAtlasTexture();
    }
    renderedSdfTextItems = graphLabelBatches.update(items, msdfTextAtlasTexture);
    for (const record of sdfRoundRectByKey.values()) {
      record.mesh.visible = false;
    }
    for (const item of items) {
      if (item?.kind !== "sdfRoundRect" || item.opacity <= 0.001) continue;
      const width = Math.max(0.0001, Number(item.width) || 0);
      const height = Math.max(0.0001, Number(item.height) || 0);
      const radius = Math.max(0, Number(item.radius) || 0);
      const record = ensureSdfRoundRect(item.key);
      if (
        Math.abs(record.width - width) > 0.0001 ||
        Math.abs(record.height - height) > 0.0001 ||
        Math.abs(record.radius - radius) > 0.0001
      ) {
        record.geometry.dispose();
        record.geometry = createRoundedRectGeometry(width, height, radius);
        record.mesh.geometry = record.geometry;
        record.width = width;
        record.height = height;
        record.radius = radius;
      }
      record.material.color.setHex(normalizeHexColor(item.color));
      record.material.opacity = item.opacity ?? 1;
      record.mesh.position.set(Number(item.x) || 0, -(Number(item.y) || 0), Number(item.z) || 1);
      record.mesh.renderOrder = Math.round(Number(item.renderOrder) || 78);
      record.mesh.visible = true;
      renderedSdfTextItems += 1;
    }
  }

  function disposeSdfTextItems() {
    disposedMeshCount += graphLabelBatches.clear();
    for (const record of sdfRoundRectByKey.values()) {
      scene.remove(record.mesh);
      record.geometry.dispose();
      record.material.dispose();
      disposedMaterialCount += 1;
      disposedMeshCount += 1;
    }
    sdfRoundRectByKey.clear();
    renderedSdfTextItems = 0;
  }

  function writeTextAtlasInstance(group, item) {
    const index = group.count;
    if (index >= group.capacity) {
      return false;
    }
    const uvRect = Array.isArray(item?.uvRect) ? item.uvRect : null;
    if (!uvRect || uvRect.length < 4 || !uvRect.every((value) => Number.isFinite(Number(value)))) {
      return false;
    }
    const width = Math.max(0.0001, Number(item.width) || 0);
    const height = Math.max(0.0001, Number(item.height) || 0);
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      return false;
    }
    const translateOffset = index * 2;
    const scaleOffset = index * 2;
    const uvOffset = index * 4;
    group.translateArray[translateOffset] = Number(item.x) || 0;
    group.translateArray[translateOffset + 1] = -(Number(item.y) || 0);
    group.scaleArray[scaleOffset] = width;
    group.scaleArray[scaleOffset + 1] = height;
    group.rotationArray[index] = -(Number(item.rotation) || 0);
    group.uvRectArray[uvOffset] = Number(uvRect[0]);
    group.uvRectArray[uvOffset + 1] = Number(uvRect[1]);
    group.uvRectArray[uvOffset + 2] = Number(uvRect[2]);
    group.uvRectArray[uvOffset + 3] = Number(uvRect[3]);
    group.opacityArray[index] = Number.isFinite(Number(item.opacity))
      ? Math.max(0, Math.min(1, Number(item.opacity)))
      : 1;
    group.count += 1;
    return true;
  }

  function updateTextAtlasGroups(textItems = []) {
    renderedTextAtlasInstances = 0;
    resetTextAtlasGroups();
    const items = Array.isArray(textItems) ? textItems.filter((item) => item?.texture && item?.uvRect) : [];
    if (!items.length) {
      return;
    }
    const buckets = new Map();
    for (const item of items) {
      const key = normalizeSrc(item.atlasKey) || normalizeSrc(item.texture?.uuid) || "text-atlas";
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = [];
        buckets.set(key, bucket);
      }
      bucket.push(item);
    }
    for (const [key, bucket] of buckets.entries()) {
      const texture = bucket[0]?.texture;
      if (!texture) {
        continue;
      }
      const group = ensureTextAtlasGroup(key, texture, bucket.length);
      if (!group) {
        continue;
      }
      for (const item of bucket) {
        if (writeTextAtlasInstance(group, item)) {
          renderedTextAtlasInstances += 1;
        }
      }
      setTextAtlasGroupCount(group, group.count);
    }
  }

  function updateTextSprites(textItems = []) {
    renderedTextSprites = 0;
    const items = Array.isArray(textItems) ? textItems.filter((item) => !item?.uvRect) : [];
    for (const item of items) {
      if (!item?.texture) {
        continue;
      }
      const width = Math.max(0.0001, Number(item.width) || 0);
      const height = Math.max(0.0001, Number(item.height) || 0);
      if (!Number.isFinite(width) || !Number.isFinite(height)) {
        continue;
      }
      const key = normalizeSrc(item.key) || normalizeSrc(item.slug) || `text:${renderedTextSprites}`;
      const record = ensureTextSprite(key);
      const textureKey = normalizeSrc(item.textureKey) || key;
      if (record.textureKey !== textureKey || record.material.map !== item.texture) {
        record.material.map = item.texture;
        record.material.needsUpdate = true;
        record.textureKey = textureKey;
      }
      const opacity = Number.isFinite(Number(item.opacity)) ? Math.max(0, Math.min(1, Number(item.opacity))) : 1;
      record.material.opacity = opacity;
      record.sprite.position.set(Number(item.x) || 0, -(Number(item.y) || 0), Number(item.z) || 60);
      record.sprite.scale.set(width, height, 1);
      record.sprite.renderOrder = Number.isFinite(Number(item.renderOrder)) ? Number(item.renderOrder) : 80;
      record.sprite.visible = opacity > 0;
      record.usedFrame = frameId;
      renderedTextSprites += 1;
    }
    for (const record of textSpritesByKey.values()) {
      if (record.usedFrame !== frameId) {
        record.sprite.visible = false;
      }
    }
  }

  function disposeTextSprites() {
    for (const record of textSpritesByKey.values()) {
      scene.remove(record.sprite);
      record.material?.dispose?.();
      disposedMaterialCount += record.material ? 1 : 0;
      disposedMeshCount += 1;
    }
    textSpritesByKey.clear();
    renderedTextSprites = 0;
  }

  function writeTextureArrayInstance(group, item, manifestEntry, pageMetaByIndex = textureArrayPageMetaByIndex) {
    const index = group.count;
    if (index >= group.capacity) {
      return false;
    }
    const layer = Math.round(Number(manifestEntry?.layer) || 0);
    const pageIndex = Math.max(0, Math.round(Number(manifestEntry?.page) || 0));
    const pageMeta = pageMetaByIndex.get(pageIndex);
    const pageLayers = Math.max(0, Math.round(Number(pageMeta?.layers) || 0));
    if (layer < 0 || layer >= pageLayers) {
      return false;
    }
    const size = getContainedSize(item);
    const translateOffset = index * 2;
    const scaleOffset = index * 2;
    const uvOffset = index * 4;
    const u0 = Number.isFinite(Number(manifestEntry?.u0)) ? Number(manifestEntry.u0) : 0;
    const v0 = Number.isFinite(Number(manifestEntry?.v0)) ? Number(manifestEntry.v0) : 0;
    const u1 = Number.isFinite(Number(manifestEntry?.u1)) ? Number(manifestEntry.u1) : 1;
    const v1 = Number.isFinite(Number(manifestEntry?.v1)) ? Number(manifestEntry.v1) : 1;
    group.translateArray[translateOffset] = Number(item.x) || 0;
    group.translateArray[translateOffset + 1] = -(Number(item.y) || 0);
    group.scaleArray[scaleOffset] = size.width;
    group.scaleArray[scaleOffset + 1] = size.height;
    group.rotationArray[index] = -(Number(item.rotation) || 0);
    group.layerArray[index] = layer;
    group.uvRectArray[uvOffset] = u0;
    group.uvRectArray[uvOffset + 1] = v0;
    group.uvRectArray[uvOffset + 2] = u1;
    group.uvRectArray[uvOffset + 3] = v1;
    group.count += 1;
    return true;
  }

  function writeBaseAtlasInstance(group, item, manifestEntry) {
    const index = group.count;
    if (index >= group.capacity) {
      return false;
    }
    const u0 = Number(manifestEntry?.u0);
    const u1 = Number(manifestEntry?.u1);
    const v0 = Number(manifestEntry?.v0);
    const v1 = Number(manifestEntry?.v1);
    if (![u0, u1, v0, v1].every(Number.isFinite)) {
      return false;
    }
    const size = getContainedSize(item);
    const translateOffset = index * 2;
    const scaleOffset = index * 2;
    const uvOffset = index * 4;
    group.translateArray[translateOffset] = Number(item.x) || 0;
    group.translateArray[translateOffset + 1] = -(Number(item.y) || 0);
    group.scaleArray[scaleOffset] = size.width;
    group.scaleArray[scaleOffset + 1] = size.height;
    group.rotationArray[index] = -(Number(item.rotation) || 0);
    group.uvRectArray[uvOffset] = u0;
    group.uvRectArray[uvOffset + 1] = v0;
    group.uvRectArray[uvOffset + 2] = u1;
    group.uvRectArray[uvOffset + 3] = v1;
    group.count += 1;
    return true;
  }

  function writeDirectTextureItem(item, src, { allowCreate = true } = {}) {
    const safeSrc = normalizeSrc(src);
    if (!safeSrc || !canUseDirectTextures()) {
      return false;
    }
    const entry = allowCreate ? ensureDirectTextureEntry(safeSrc) : getDirectTextureEntry(safeSrc);
    if (!entry?.loaded || !entry.texture || entry.failed) {
      return false;
    }
    const existingGroup = directTextureGroupsBySrc.get(safeSrc);
    const nextCapacity = existingGroup ? Math.max(existingGroup.capacity, existingGroup.count + 1) : 1;
    const group = ensureDirectTextureGroup(safeSrc, nextCapacity);
    if (!group) {
      return false;
    }
    return writeBaseAtlasInstance(group, item, {
      u0: 0,
      v0: 0,
      u1: 1,
      v1: 1
    });
  }

  function disposeDirectTextureEntry(entry, reason = "rendererDispose") {
    if (!entry) {
      return;
    }
    entry.disposed = true;
    disposeDirectTextureGroup(entry.src);
    entry.texture?.dispose?.();
    disposedTextureCount += entry.texture ? 1 : 0;
    disposedTextureReasonCounts[reason] = (disposedTextureReasonCounts[reason] || 0) + 1;
    directTextureEntriesBySrc.delete(entry.src);
  }

  function trimDirectTextureEntries(activeSources) {
    const activeSourceSet = activeSources instanceof Set ? activeSources : new Set();
    for (const entry of Array.from(directTextureEntriesBySrc.values())) {
      if (activeSourceSet.has(entry.src)) {
        continue;
      }
      const lastUsedFrame = Number(entry.lastUsedFrame) || 0;
      const keepFrames = Math.max(0, Number(currentDetailTextureKeepFrames) || 0);
      if (keepFrames === 0 || frameId - lastUsedFrame > keepFrames) {
        disposeDirectTextureEntry(entry, "idle");
      }
    }
  }

  function getDetailCandidates(visibleItems, view, viewBounds) {
    if (!currentDetailTextureEnabled || currentDetailTextureLimit <= 0) {
      return [];
    }
    const safeZoom = Math.max(0.0001, Number(view?.viewZoom) || 1);
    const threshold = currentDetailTextureMinScreenPx;
    const candidates = [];
    const visibleDetailItems = [];
    for (const item of visibleItems) {
      if (!item?.detailSrc || !intersectsBounds(item, viewBounds)) {
        continue;
      }
      if (currentDetailTextureRequiresFocus && !item.focused) {
        continue;
      }
      visibleDetailItems.push(item);
      const screenLong = Math.max(Number(item.width) || 0, Number(item.height) || 0) * safeZoom;
      if (!item.focused && screenLong < threshold) {
        continue;
      }
      candidates.push(item);
    }
    candidates.sort((a, b) => getItemPriority(a, view) - getItemPriority(b, view));
    const limit = Math.max(1, Math.round(Number(currentDetailTextureLimit) || 1));
    const lead = candidates[0];
    const leadGroupKey =
      typeof lead?.detailGroupKey === "string" && lead.detailGroupKey.trim() ? lead.detailGroupKey.trim() : "";
    if (limit > 1 && leadGroupKey && lead?.detailGroupMode === "overview-project") {
      const grouped = [];
      const rest = [];
      const detailPool = visibleDetailItems.slice().sort((a, b) => getItemPriority(a, view) - getItemPriority(b, view));
      for (const item of detailPool) {
        const groupKey =
          typeof item?.detailGroupKey === "string" && item.detailGroupKey.trim() ? item.detailGroupKey.trim() : "";
        if (groupKey === leadGroupKey) {
          grouped.push(item);
        } else {
          rest.push(item);
        }
      }
      return [...grouped, ...rest].slice(0, limit);
    }
    return candidates.slice(0, limit);
  }

  function disposeDetailTextureArrayPage(entry, reason = "rendererDispose") {
    if (!entry) {
      return;
    }
    entry.disposed = true;
    disposeDetailTextureArrayGroup(entry.page);
    entry.texture?.dispose?.();
    disposedTextureCount += entry.texture ? 1 : 0;
    disposedTextureReasonCounts[reason] = (disposedTextureReasonCounts[reason] || 0) + 1;
    detailTextureArrayEntriesByPage.delete(entry.page);
  }

  function trimDetailTextureArrayPages(activePages) {
    const activePageSet = activePages instanceof Set ? activePages : new Set();
    const entries = Array.from(detailTextureArrayEntriesByPage.values()).sort(
      (a, b) => (a.lastUsedFrame || 0) - (b.lastUsedFrame || 0)
    );
    for (const entry of entries) {
      if (activePageSet.has(entry.page)) {
        continue;
      }
      if (detailTextureArrayEntriesByPage.size <= currentDetailTextureArrayPageLimit) {
        break;
      }
      disposeDetailTextureArrayPage(entry, "hardLimit");
    }
    if (currentDetailTextureArrayPageLimit === 0) {
      for (const entry of Array.from(detailTextureArrayEntriesByPage.values())) {
        if (!activePageSet.has(entry.page)) {
          disposeDetailTextureArrayPage(entry, "hardLimit");
        }
      }
    }
  }

  function selectVisibleItems(items, bounds, view, maxItems = currentMaxItems) {
    const visible = [];
    for (const item of items) {
      if (!item || !intersectsBounds(item, bounds)) {
        continue;
      }
      visible.push(item);
    }
    visible.sort((a, b) => getItemPriority(a, view) - getItemPriority(b, view));
    return visible.slice(0, Math.max(1, Math.round(Number(maxItems) || currentMaxItems)));
  }

  function getItemKey(item) {
    return normalizeSrc(item?.key) || `${normalizeSrc(item?.slug)}:${Number(item?.mediaIndex) || 0}`;
  }

  function getTransitionVisibleItems(targetVisibleItems, bounds, view, maxItems) {
    if (!transitionSeedItems.length || frameId > transitionMaxItemsUntilFrame) {
      if (frameId > transitionMaxItemsUntilFrame) {
        transitionSeedItems = [];
      }
      transitionTargetVisibleCount = targetVisibleItems.length;
      transitionRenderedVisibleCount = targetVisibleItems.length;
      return targetVisibleItems;
    }

    const maxCount = Math.max(1, Math.round(Number(maxItems) || currentMaxItems));
    const elapsedFrames = Math.max(0, frameId - transitionSeedStartFrame + 1);
    const targetQuota = Math.min(
      targetVisibleItems.length,
      maxCount,
      Math.max(1, elapsedFrames * Math.max(1, transitionItemChunkSize))
    );
    const targetSlice = targetVisibleItems.slice(0, targetQuota);
    const staged = targetSlice;
    staged.sort((a, b) => getItemPriority(a, view) - getItemPriority(b, view));
    transitionTargetVisibleCount = targetVisibleItems.length;
    transitionRenderedVisibleCount = staged.length;
    return staged.slice(0, maxCount);
  }

  function shouldSuspendDetailLoadsForMotion(view) {
    detailLoadLastPanPx = 0;
    detailLoadLastZoomDelta = 0;
    if (!lastView || currentDetailLoadSettleFrames <= 0) {
      return frameId <= detailLoadHoldUntilFrame;
    }
    const safeZoom = Math.max(0.0001, Number(view?.viewZoom) || 1);
    const previousZoom = Math.max(0.0001, Number(lastView?.viewZoom) || safeZoom);
    const panPx = Math.hypot(
      ((Number(view?.viewX) || 0) - (Number(lastView?.viewX) || 0)) * safeZoom,
      ((Number(view?.viewY) || 0) - (Number(lastView?.viewY) || 0)) * safeZoom
    );
    const zoomDelta = Math.abs(Math.log(safeZoom / previousZoom));
    detailLoadLastPanPx = panPx;
    detailLoadLastZoomDelta = zoomDelta;
    if (panPx > currentDetailLoadPanEpsPx || zoomDelta > currentDetailLoadZoomEps) {
      detailLoadHoldUntilFrame = Math.max(detailLoadHoldUntilFrame, frameId + currentDetailLoadSettleFrames);
    }
    return frameId <= detailLoadHoldUntilFrame;
  }

  function update({ width, height, viewX, viewY, viewZoom, items = [], textItems = [] } = {}) {
    if (disposed || graphContextLost) {
      return;
    }
    frameId += 1;
    applyMemoryProfile();
    resizeRenderer(width, height);
    const view = {
      width: Math.max(1, Number(width) || renderWidth || 1),
      height: Math.max(1, Number(height) || renderHeight || 1),
      viewX: Number(viewX) || 0,
      viewY: Number(viewY) || 0,
      viewZoom: Math.max(0.0001, Number(viewZoom) || 1)
    };
    const { viewBounds, paddedBounds } = updateCamera(view);
    const stagedMaxItemsActive = transitionMaxItems > 0 && frameId <= transitionMaxItemsUntilFrame;
    if (stagedMaxItemsActive) {
      transitionStagedFrameCount += 1;
    }
    const effectiveMaxItems = stagedMaxItemsActive
      ? Math.max(1, Math.min(currentMaxItems, transitionMaxItems))
      : currentMaxItems;
    const targetVisibleItems = selectVisibleItems(Array.isArray(items) ? items : [], paddedBounds, view, effectiveMaxItems);
    const visibleItems = getTransitionVisibleItems(targetVisibleItems, paddedBounds, view, effectiveMaxItems);
    const useTextureArray = canUseTextureArray();
    const baseArrayHasFailedPages = Array.from(textureArrayEntriesByPage.values()).some((entry) => entry.failed);
    const useBaseAtlasForAllBase = canUseBaseAtlas() && (currentPreferBaseAtlas || !useTextureArray || baseArrayHasFailedPages);
    baseAtlasFallbackActive = useBaseAtlasForAllBase;
    const activeBasePages = new Set();
    const activeDetailArrayPages = new Set();
    const activeDirectTextureSources = new Set();
    const detailCoveredKeys = new Set();
    visibleItemCount = visibleItems.length;
    skippedBaseMissingEntryCount = 0;
    skippedBaseArrayUnavailableCount = 0;
    renderedBaseInstances = 0;
    renderedDetailOverlays = 0;
    const motionDetailLoadsSuspended = shouldSuspendDetailLoadsForMotion(view);
    const optionalLoadsSuspended = frameId <= transitionOptionalLoadHoldUntilFrame;
    const detailLoadsSuspended = optionalLoadsSuspended || motionDetailLoadsSuspended;
    if (optionalLoadsSuspended) {
      optionalLoadSuspendedFrameCount += 1;
    }
    if (motionDetailLoadsSuspended) {
      detailLoadSuspendedFrameCount += 1;
    }
    if (useBaseAtlasForAllBase) {
      pumpBaseAtlasPageLoads();
    } else {
      pumpTextureArrayPageLoads();
    }
    if (!detailLoadsSuspended) {
      pumpDetailTextureArrayPageLoads();
    }
    resetTextureArrayGroups();
    resetBaseAtlasGroups();
    resetDetailTextureArrayGroups();
    resetDirectTextureGroups();

    const detailCandidates = getDetailCandidates(visibleItems, view, viewBounds);
    for (const item of detailCandidates) {
        const detailSrc = normalizeSrc(item.detailSrc || item.previewSrc || item.src);
        if (currentUseOriginalDetailSources && detailSrc) {
          activeDirectTextureSources.add(detailSrc);
          if (writeDirectTextureItem(item, detailSrc, { allowCreate: !detailLoadsSuspended })) {
            detailCoveredKeys.add(item.key);
            renderedDetailOverlays += 1;
          }
          continue;
        }
        if (!detailLoadsSuspended && canUseDetailTextureArray() && detailSrc) {
          const manifestEntry = detailTextureArrayEntriesBySrc[detailSrc];
          if (manifestEntry) {
            const pageIndex = Math.max(0, Math.round(Number(manifestEntry.page) || 0));
            activeDetailArrayPages.add(pageIndex);
            const pageEntry = ensureDetailTextureArrayPage(pageIndex);
            if (pageEntry?.loaded && pageEntry.texture && !pageEntry.failed) {
              const existingGroup = detailTextureArrayGroupsByPage.get(pageIndex);
              const nextCapacity = existingGroup ? Math.max(existingGroup.capacity, existingGroup.count + 1) : 8;
              const group = ensureDetailTextureArrayGroup(pageIndex, nextCapacity);
              if (group && writeTextureArrayInstance(group, item, manifestEntry, detailTextureArrayPageMetaByIndex)) {
                detailCoveredKeys.add(item.key);
                renderedDetailOverlays += 1;
                continue;
              }
            }
          }
        }
      continue;
    }

    // The load delay counts rendered frames. A camera jump can leave the scene
    // idle before the delay expires and prevent the high-resolution request.
    detailFramePending = detailLoadsSuspended && detailCandidates.some(item => !detailCoveredKeys.has(item.key));
    for (const item of visibleItems) {
      if (detailCoveredKeys.has(item.key)) {
        continue;
      }
      const src = normalizeSrc(item.src);
      if (useBaseAtlasForAllBase) {
        const manifestEntry = baseAtlasEntriesBySrc[src];
        if (!manifestEntry) {
          skippedBaseMissingEntryCount += 1;
        } else {
          const pageIndex = Math.max(0, Math.round(Number(manifestEntry.page) || 0));
          activeBasePages.add(pageIndex);
          const pageEntry = ensureBaseAtlasPage(pageIndex);
          if (pageEntry?.loaded && pageEntry.texture && !pageEntry.failed) {
            const existingGroup = baseAtlasGroupsByPage.get(pageIndex);
            const nextCapacity = existingGroup ? Math.max(existingGroup.capacity, existingGroup.count + 1) : 64;
            const group = ensureBaseAtlasGroup(pageIndex, nextCapacity);
            if (group && writeBaseAtlasInstance(group, item, manifestEntry)) {
              renderedBaseInstances += 1;
              continue;
            }
          } else {
            skippedBaseArrayUnavailableCount += 1;
          }
        }
      }
      if (useTextureArray && !useBaseAtlasForAllBase) {
        const manifestEntry = textureArrayEntriesBySrc[src];
        if (!manifestEntry) {
          skippedBaseMissingEntryCount += 1;
        } else {
          const pageIndex = Math.max(0, Math.round(Number(manifestEntry.page) || 0));
          const pageEntry = ensureTextureArrayPage(pageIndex);
          if (pageEntry?.loaded && pageEntry.texture && !pageEntry.failed) {
            const existingGroup = textureArrayGroupsByPage.get(pageIndex);
            const nextCapacity = existingGroup ? Math.max(existingGroup.capacity, existingGroup.count + 1) : 64;
            const group = ensureTextureArrayGroup(pageIndex, nextCapacity);
            if (group && writeTextureArrayInstance(group, item, manifestEntry)) {
              renderedBaseInstances += 1;
              continue;
            }
          } else {
            skippedBaseArrayUnavailableCount += 1;
          }
        }
      } else {
        skippedBaseArrayUnavailableCount += 1;
      }
      continue;
    }

    for (const group of textureArrayGroupsByPage.values()) {
      setTextureArrayGroupCount(group, group.count);
    }
    for (const group of baseAtlasGroupsByPage.values()) {
      setBaseAtlasGroupCount(group, group.count);
    }
    for (const group of detailTextureArrayGroupsByPage.values()) {
      setTextureArrayGroupCount(group, group.count);
    }
    for (const group of directTextureGroupsBySrc.values()) {
      setBaseAtlasGroupCount(group, group.count);
    }

    trimBaseAtlasPages(activeBasePages);
    trimDetailTextureArrayPages(activeDetailArrayPages);
    trimDirectTextureEntries(activeDirectTextureSources);
    updateSdfTextItems(textItems);
    updateTextAtlasGroups(textItems);
    updateTextSprites(textItems);
    lastView = view;
    lastHitItems = visibleItems;
    renderer.render(scene, camera);
  }

  function screenToWorld(clientX, clientY) {
    if (!lastView) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    const width = rect.width || lastView.width || 1;
    const height = rect.height || lastView.height || 1;
    return {
      x: lastView.viewX + (Number(clientX) - rect.left - width / 2) / lastView.viewZoom,
      y: lastView.viewY + (Number(clientY) - rect.top - height / 2) / lastView.viewZoom
    };
  }

  function hitTest(clientX, clientY, { slopPx = 0 } = {}) {
    if (disposed || !lastHitItems.length || !lastView) {
      return null;
    }
    const point = screenToWorld(clientX, clientY);
    if (!point) {
      return null;
    }
    const slopWorld = Math.max(0, Number(slopPx) || 0) / lastView.viewZoom;
    for (let index = lastHitItems.length - 1; index >= 0; index -= 1) {
      const item = lastHitItems[index];
      const size = getContainedSize(item);
      const halfW = size.width * 0.5 + slopWorld;
      const halfH = size.height * 0.5 + slopWorld;
      const dx = point.x - (Number(item.x) || 0);
      const dy = point.y - (Number(item.y) || 0);
      const rotation = Number(item.rotation) || 0;
      const cos = Math.cos(rotation);
      const sin = Math.sin(rotation);
      const localX = dx * cos + dy * sin;
      const localY = -dx * sin + dy * cos;
      if (Math.abs(localX) <= halfW && Math.abs(localY) <= halfH) {
        return {
          key: item.key,
          slug: item.slug,
          mediaIndex: item.mediaIndex,
          src: item.src,
          worldX: point.x,
          worldY: point.y
        };
      }
    }
    return null;
  }

  function releaseTransientResources({ render = true, disposeRenderLists = false } = {}) {
    transitionReleaseCount += 1;
    for (const entry of Array.from(detailTextureArrayEntriesByPage.values())) {
      disposeDetailTextureArrayPage(entry, "scope");
    }
    for (const entry of Array.from(directTextureEntriesBySrc.values())) {
      disposeDirectTextureEntry(entry, "scope");
    }
    if (disposeRenderLists) {
      renderer.renderLists?.dispose?.();
      renderListDisposeCount += 1;
    }
    if (render && !graphContextLost) {
      renderer.render(scene, camera);
    }
  }

  function beginSceneTransition({
    reason = "scene-change",
    holdFrames = DEFAULT_TRANSITION_HOLD_FRAMES,
    maxItems = DEFAULT_TRANSITION_MAX_ITEMS
  } = {}) {
    const safeHoldFrames = Math.max(0, Math.round(Number(holdFrames) || 0));
    const safeMaxItems = Math.max(0, Math.round(Number(maxItems) || 0));
    transitionReason = typeof reason === "string" && reason.trim() ? reason.trim() : "scene-change";
    transitionOptionalLoadHoldUntilFrame = Math.max(transitionOptionalLoadHoldUntilFrame, frameId + safeHoldFrames);
    if (safeMaxItems > 0) {
      transitionMaxItems = safeMaxItems;
      transitionMaxItemsUntilFrame = Math.max(transitionMaxItemsUntilFrame, frameId + safeHoldFrames);
    }
    const seedLimit = safeMaxItems > 0 ? safeMaxItems : currentMaxItems;
    transitionSeedItems = Array.isArray(lastHitItems) ? lastHitItems.slice(0, Math.max(1, seedLimit)) : [];
    transitionSeedStartFrame = frameId;
    transitionItemChunkSize =
      safeMaxItems > 0
        ? Math.max(4, Math.min(12, Math.ceil(safeMaxItems / 8)))
        : DEFAULT_TRANSITION_ITEM_CHUNK;
    return {
      reason: transitionReason,
      holdFrames: safeHoldFrames,
      maxItems: safeMaxItems,
      holdUntilFrame: transitionOptionalLoadHoldUntilFrame
    };
  }

  function releaseGpuResources({ render = true } = {}) {
    releaseTransientResources({ render });
    disposeTextureArrayGroups();
    disposeBaseAtlasGroups();
    disposeDetailTextureArrayGroups();
    disposeDirectTextureGroups();
    disposeTextAtlasGroups();
    disposeTextSprites();
    disposeSdfTextItems();
    msdfTextAtlasGeneration += 1;
    msdfTextAtlasLoading = false;
    msdfTextAtlasFailed = false;
    if (msdfTextAtlasTexture) {
      msdfTextAtlasTexture.dispose?.();
      disposedTextureCount += 1;
      disposedTextureReasonCounts.rendererDispose = (disposedTextureReasonCounts.rendererDispose || 0) + 1;
      msdfTextAtlasTexture = null;
      msdfTextAtlasReady = false;
      msdfTextAtlasLoading = false;
    }
    for (const entry of textureArrayEntriesByPage.values()) {
      entry.disposed = true;
      if (entry?.texture) {
        entry.texture.dispose?.();
        disposedTextureCount += 1;
        disposedTextureReasonCounts.rendererDispose = (disposedTextureReasonCounts.rendererDispose || 0) + 1;
      }
    }
    textureArrayEntriesByPage.clear();
    for (const entry of baseAtlasEntriesByPage.values()) {
      entry.disposed = true;
      if (entry?.texture) {
        entry.texture.dispose?.();
        disposedTextureCount += 1;
        disposedTextureReasonCounts.rendererDispose = (disposedTextureReasonCounts.rendererDispose || 0) + 1;
      }
    }
    baseAtlasEntriesByPage.clear();
    for (const entry of detailTextureArrayEntriesByPage.values()) {
      entry.disposed = true;
      if (entry?.texture) {
        entry.texture.dispose?.();
        disposedTextureCount += 1;
        disposedTextureReasonCounts.rendererDispose = (disposedTextureReasonCounts.rendererDispose || 0) + 1;
      }
    }
    detailTextureArrayEntriesByPage.clear();
    for (const entry of directTextureEntriesBySrc.values()) {
      entry.disposed = true;
      if (entry?.texture) {
        entry.texture.dispose?.();
        disposedTextureCount += 1;
        disposedTextureReasonCounts.rendererDispose = (disposedTextureReasonCounts.rendererDispose || 0) + 1;
      }
    }
    directTextureEntriesBySrc.clear();
    renderer.renderLists?.dispose?.();
    renderListDisposeCount += 1;
  }

  function renderExternalScene(externalScene, externalCamera) {
    if (disposed || !externalScene || !externalCamera) {
      return false;
    }
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth?.();
    renderer.render(externalScene, externalCamera);
    renderer.autoClear = previousAutoClear;
    return true;
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    canvas.removeEventListener("webglcontextlost", onGraphContextLost);
    canvas.removeEventListener("webglcontextrestored", onGraphContextRestored);
    textureTransport?.dispose();
    releaseGpuResources();
    graphLabelBatches.dispose();
    renderer.dispose();
    canvas.remove();
    stage.classList.remove("has-webgl-media");
  }

  function onGraphContextLost(event) {
    event.preventDefault();
    graphContextLost = true;
  }

  function onGraphContextRestored() {
    graphContextLost = false;
    releaseGpuResources({ render: false });
    preloadBaseResources();
    onTextureLoad?.();
  }

  if (textureTransport) {
    canvas.addEventListener("webglcontextlost", onGraphContextLost);
    canvas.addEventListener("webglcontextrestored", onGraphContextRestored);
  }

  function getStats() {
    const textureArraySupported = canUseTextureArray();
    const textureArrayEntries = Array.from(textureArrayEntriesByPage.values());
    const loadedTextureArrayEntries = textureArrayEntries.filter((entry) => entry.loaded && entry.texture && !entry.failed);
    const loadingTextureArrayEntries = textureArrayEntries.filter((entry) => entry.loading);
    const queuedTextureArrayEntries = textureArrayEntries.filter(
      (entry) => !entry.loaded && !entry.loading && !entry.failed
    );
    const failedTextureArrayEntries = textureArrayEntries.filter((entry) => entry.failed);
    const retryableTextureArrayEntries = failedTextureArrayEntries.filter((entry) =>
      shouldRetryTextureArrayEntry(entry, { base: true })
    );
    const baseAtlasEntries = Array.from(baseAtlasEntriesByPage.values());
    const loadedBaseAtlasEntries = baseAtlasEntries.filter((entry) => entry.loaded && entry.texture && !entry.failed);
    const loadingBaseAtlasEntries = baseAtlasEntries.filter((entry) => entry.loading);
    const queuedBaseAtlasEntries = baseAtlasEntries.filter((entry) => !entry.loaded && !entry.loading && !entry.failed);
    const failedBaseAtlasEntries = baseAtlasEntries.filter((entry) => entry.failed);
    const retryableBaseAtlasEntries = failedBaseAtlasEntries.filter(shouldRetryBaseAtlasEntry);
    const detailTextureArrayEntries = Array.from(detailTextureArrayEntriesByPage.values());
    const loadedDetailTextureArrayEntries = detailTextureArrayEntries.filter(
      (entry) => entry.loaded && entry.texture && !entry.failed
    );
    const loadingDetailTextureArrayEntries = detailTextureArrayEntries.filter((entry) => entry.loading);
    const queuedDetailTextureArrayEntries = detailTextureArrayEntries.filter(
      (entry) => !entry.loaded && !entry.loading && !entry.failed
    );
    const failedDetailTextureArrayEntries = detailTextureArrayEntries.filter((entry) => entry.failed);
    const retryableDetailTextureArrayEntries = failedDetailTextureArrayEntries.filter(shouldRetryTextureArrayEntry);
    const directTextureEntries = Array.from(directTextureEntriesBySrc.values());
    const loadedDirectTextureEntries = directTextureEntries.filter((entry) => entry.loaded && entry.texture && !entry.failed);
    const loadingDirectTextureEntries = directTextureEntries.filter((entry) => entry.loading);
    const queuedDirectTextureEntries = directTextureEntries.filter(
      (entry) => !entry.loaded && !entry.loading && !entry.failed
    );
    const failedDirectTextureEntries = directTextureEntries.filter((entry) => entry.failed);
    const optionalLoadsSuspended = frameId <= transitionOptionalLoadHoldUntilFrame;
    const textureArrayLoaded = loadedTextureArrayEntries.length > 0;
    const textureArrayComplete = textureArraySupported && loadedTextureArrayEntries.length === textureArrayPages.length;
    const textureArrayLoading = loadingTextureArrayEntries.length > 0;
    let textureArrayMegapixels = 0;
    for (const entry of loadedTextureArrayEntries) {
      textureArrayMegapixels += (textureArrayWidth * textureArrayHeight * Math.max(0, Number(entry.layers) || 0)) / 1000000;
    }
    let baseAtlasMegapixels = 0;
    for (const entry of loadedBaseAtlasEntries) {
      baseAtlasMegapixels += (Math.max(1, Number(entry.width) || 1) * Math.max(1, Number(entry.height) || 1)) / 1000000;
    }
    let detailTextureArrayMegapixels = 0;
    for (const entry of loadedDetailTextureArrayEntries) {
      detailTextureArrayMegapixels +=
        (detailTextureArrayWidth * detailTextureArrayHeight * Math.max(0, Number(entry.layers) || 0)) / 1000000;
    }
    let textureArrayDraws = 0;
    for (const group of textureArrayGroupsByPage.values()) {
      textureArrayDraws += group.count || 0;
    }
    let baseAtlasDraws = 0;
    for (const group of baseAtlasGroupsByPage.values()) {
      baseAtlasDraws += group.count || 0;
    }
    let directTextureDraws = 0;
    for (const group of directTextureGroupsBySrc.values()) {
      directTextureDraws += group.count || 0;
    }
    let textureMegapixels = 0;
    textureMegapixels += textureArrayMegapixels;
    textureMegapixels += baseAtlasMegapixels;
    textureMegapixels += detailTextureArrayMegapixels;
    const scopeCounts = {};
    for (const item of lastHitItems) {
      const scope = normalizeScope(item.scope);
      if (scope) {
        scopeCounts[scope] = (scopeCounts[scope] || 0) + 1;
      }
    }
    return {
      frameId,
      meshes: renderedBaseInstances + renderedDetailOverlays,
      allocatedMeshes:
        textureArrayGroupsByPage.size +
        baseAtlasGroupsByPage.size +
        detailTextureArrayGroupsByPage.size +
        directTextureGroupsBySrc.size +
        textAtlasGroupsByKey.size,
      hiddenMeshes: 0,
      textures:
        loadedTextureArrayEntries.length +
        loadedBaseAtlasEntries.length +
        loadedDetailTextureArrayEntries.length +
        loadedDirectTextureEntries.length,
      textureMegapixels: Number(textureMegapixels.toFixed(2)),
      rendererTextures: renderer.info?.memory?.textures || 0,
      rendererPrograms: renderer.info?.programs?.length || 0,
      detailTextureLimit: currentDetailTextureLimit,
      detailTextureArrayPageLimit: currentDetailTextureArrayPageLimit,
      maxTextureLongEdge: currentMaxTextureLongEdge,
      transition: {
        optionalLoadsSuspended,
        holdFramesRemaining: optionalLoadsSuspended ? Math.max(0, transitionOptionalLoadHoldUntilFrame - frameId) : 0,
        holdUntilFrame: transitionOptionalLoadHoldUntilFrame,
        stagedMaxItemsActive: transitionMaxItems > 0 && frameId <= transitionMaxItemsUntilFrame,
        stagedMaxItems: transitionMaxItems,
        stagedUntilFrame: transitionMaxItemsUntilFrame,
        reason: transitionReason,
        releases: transitionReleaseCount,
        suspendedFrames: optionalLoadSuspendedFrameCount,
        stagedFrames: transitionStagedFrameCount,
        seedItems: transitionSeedItems.length,
        targetVisibleItems: transitionTargetVisibleCount,
        renderedVisibleItems: transitionRenderedVisibleCount,
        itemChunkSize: transitionItemChunkSize
      },
      detailLoadScheduler: {
        suspended: frameId <= detailLoadHoldUntilFrame,
        holdFramesRemaining: frameId <= detailLoadHoldUntilFrame ? Math.max(0, detailLoadHoldUntilFrame - frameId) : 0,
        suspendedFrames: detailLoadSuspendedFrameCount,
        panPx: Number(detailLoadLastPanPx.toFixed(2)),
        zoomDelta: Number(detailLoadLastZoomDelta.toFixed(5)),
        settleFrames: currentDetailLoadSettleFrames,
        panEpsPx: currentDetailLoadPanEpsPx,
        zoomEps: currentDetailLoadZoomEps
      },
      textureArray: {
        enabled: textureArraySupported,
        mode: "ktx2-uastc-array-pages",
        width: textureArrayWidth,
        height: textureArrayHeight,
        pages: textureArrayPages.length,
        loadedPages: loadedTextureArrayEntries.length,
        loadingPages: loadingTextureArrayEntries.length,
        queuedPages: queuedTextureArrayEntries.length,
        failedPages: failedTextureArrayEntries.length,
        retryablePages: retryableTextureArrayEntries.length,
        layers: textureArrayPages.reduce((sum, page) => sum + page.layers, 0),
        loaded: textureArrayLoaded,
        complete: textureArrayComplete,
        loading: textureArrayLoading,
        failed: failedTextureArrayEntries.length > 0,
        loads: textureArrayLoadCount,
        loadErrors: textureArrayLoadErrorCount,
        draws: textureArrayDraws,
        fallbackActive: baseAtlasFallbackActive,
        megapixels: Number(textureArrayMegapixels.toFixed(2))
      },
      baseAtlas: {
        enabled: canUseBaseAtlas(),
        mode: "webp-atlas-pages",
        preferred: currentPreferBaseAtlas,
        active: baseAtlasFallbackActive,
        pages: baseAtlasPages.length,
        loadedPages: loadedBaseAtlasEntries.length,
        loadingPages: loadingBaseAtlasEntries.length,
        queuedPages: queuedBaseAtlasEntries.length,
        failedPages: failedBaseAtlasEntries.length,
        retryablePages: retryableBaseAtlasEntries.length,
        entries: Object.keys(baseAtlasEntriesBySrc).length,
        loads: baseAtlasLoadCount,
        loadErrors: baseAtlasLoadErrorCount,
        draws: baseAtlasDraws,
        megapixels: Number(baseAtlasMegapixels.toFixed(2))
      },
      detailTextureArray: {
        enabled: canUseDetailTextureArray(),
        mode: "ktx2-uastc-array-pages",
        width: detailTextureArrayWidth,
        height: detailTextureArrayHeight,
        pages: detailTextureArrayPages.length,
        loadedPages: loadedDetailTextureArrayEntries.length,
        loadingPages: loadingDetailTextureArrayEntries.length,
        queuedPages: queuedDetailTextureArrayEntries.length,
        failedPages: failedDetailTextureArrayEntries.length,
        retryablePages: retryableDetailTextureArrayEntries.length,
        layers: detailTextureArrayPages.reduce((sum, page) => sum + page.layers, 0),
        loads: detailTextureArrayLoadCount,
        loadErrors: detailTextureArrayLoadErrorCount,
        megapixels: Number(detailTextureArrayMegapixels.toFixed(2))
      },
      directTextures: {
        enabled: canUseDirectTextures(),
        mode: "source-memory-texture-loader",
        entries: directTextureEntries.length,
        loaded: loadedDirectTextureEntries.length,
        loading: loadingDirectTextureEntries.length,
        queued: queuedDirectTextureEntries.length,
        failed: failedDirectTextureEntries.length,
        loads: directTextureLoadCount,
        loadErrors: directTextureLoadErrorCount,
        draws: directTextureDraws
      },
      qualityCounts: {
        base: renderedBaseInstances,
        preview: 0,
        detail: renderedDetailOverlays
      },
      drawCounts: {
        visibleItems: visibleItemCount,
        baseDraws: renderedBaseInstances,
        detailOverlays: renderedDetailOverlays,
        sdfTextItems: renderedSdfTextItems,
        textAtlasInstances: renderedTextAtlasInstances,
        textSprites: renderedTextSprites,
        videoOverlays: 0,
        skippedBaseMissingEntry: skippedBaseMissingEntryCount,
        skippedBaseArrayUnavailable: skippedBaseArrayUnavailableCount
      },
      scopeCounts,
      releasedSourceImages: 0,
      resizedTextures: resizedTextureCount,
      textureLoadState: {
        textureArrayLoaded: loadedTextureArrayEntries.length,
        textureArrayLoading: loadingTextureArrayEntries.length,
        textureArrayQueued: queuedTextureArrayEntries.length,
        textureArrayFailed: failedTextureArrayEntries.length,
        baseAtlasLoaded: loadedBaseAtlasEntries.length,
        baseAtlasLoading: loadingBaseAtlasEntries.length,
        baseAtlasQueued: queuedBaseAtlasEntries.length,
        baseAtlasFailed: failedBaseAtlasEntries.length,
        detailTextureArrayLoaded: loadedDetailTextureArrayEntries.length,
        detailTextureArrayLoading: loadingDetailTextureArrayEntries.length,
        detailTextureArrayQueued: queuedDetailTextureArrayEntries.length,
        detailTextureArrayFailed: failedDetailTextureArrayEntries.length,
        directTextureLoaded: loadedDirectTextureEntries.length,
        directTextureLoading: loadingDirectTextureEntries.length,
        directTextureQueued: queuedDirectTextureEntries.length,
        directTextureFailed: failedDirectTextureEntries.length
      },
      rendererMemory: {
        textures: renderer.info?.memory?.textures || 0,
        geometries: renderer.info?.memory?.geometries || 0,
        programs: renderer.info?.programs?.length || 0
      },
      disposedTotals: {
        textures: disposedTextureCount,
        meshes: disposedMeshCount,
        materials: disposedMaterialCount
      },
      disposedTextureReasons: { ...disposedTextureReasonCounts },
      lifecycleTotals: {
        textureTransportFallbacks,
        createdMeshes: createdInstancedGroupCount,
        reactivatedMeshes: 0,
        hiddenMeshEvents: 0,
        renderListDisposes: renderListDisposeCount,
        disposedTextures: disposedTextureCount,
        disposedMeshes: disposedMeshCount,
        disposedMaterials: disposedMaterialCount,
        textureArrayLoads: textureArrayLoadCount,
        textureArrayLoadErrors: textureArrayLoadErrorCount,
        baseAtlasLoads: baseAtlasLoadCount,
        baseAtlasLoadErrors: baseAtlasLoadErrorCount,
        detailTextureArrayLoads: detailTextureArrayLoadCount,
        detailTextureArrayLoadErrors: detailTextureArrayLoadErrorCount,
        directTextureLoads: directTextureLoadCount,
        directTextureLoadErrors: directTextureLoadErrorCount
      },
      pixelRatio: renderPixelRatio,
      width: renderWidth,
      height: renderHeight
    };
  }

  return {
    canvas,
    update,
    hitTest,
    getStats,
    hasPendingDetailFrame: () => !disposed && !graphContextLost && detailFramePending,
    hasActiveVideo: () => false,
    getRenderer: () => renderer,
    renderExternalScene,
    preloadBaseResources,
    preloadTextureArrayPages,
    preloadBaseAtlasPages,
    beginSceneTransition,
    releaseTransientResources,
    releaseGpuResources,
    dispose
  };
}
