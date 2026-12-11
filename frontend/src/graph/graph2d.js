import ForceGraph from "force-graph";

const LABEL_FONT = '"Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", sans-serif';
const INK = "#dfe5f5";
// 名字描边用夜空底色，压在连线和光晕上也能读清。
const LABEL_HALO = "rgba(11, 20, 40, 0.9)";
// 常态连线按两端节点的章节色渐变，透明度压低，整体像星座连线。
const LINK_ALPHA = 0.24;
// 节点外一圈淡光晕：半径相对节点半径，透明度从这个值淡到 0。普通混合，密集处不会叠加变亮。
const GLOW_SCALE = 2.1;
const GLOW_ALPHA = 0.22;
// 沿学习路径飞行时，路径连线上的光点从起点流向终点，走完一条线的毫秒数。
const PARTICLE_PERIOD = 2400;
// 变暗时的透明度：节点留一点影子，连线几乎消失。
const DIM_NODE = 0.12;
const DIM_LINK = 0.06;
// 章节视图里别章的节点：画小、画淡，只用来说明本章知识和哪些别章知识相连。
const GHOST_NODE = 0.4;
const GHOST_LINK = 0.5;
const GHOST_SCALE = 0.75;
const radiusOf = node => (node.ghost ? node.radius * GHOST_SCALE : node.radius);
// 名字和节点一样跟着缩放：字号（世界坐标）随节点半径增大，关键节点的名字更大。
// 名字在屏幕上小于 LABEL_HIDE_PX 时不画，到 LABEL_SHOW_PX 时完全不透明；
// 所以放大时大节点的名字先出现，继续放大小节点的名字才陆续淡入。
const labelSize = radius => 1.8 + radius * 0.5;
const LABEL_HIDE_PX = 7;
const LABEL_SHOW_PX = 10;
const LABEL_MAX_PX = 16;
// 点亮、筛选和核心节点的名字在屏幕上至少这么大。
const LABEL_FORCED_PX = 12;
// 全景只画核心知识点；其余节点在镜头放大到全景缩放的 REVEAL_FROM 倍时开始浮现，到 REVEAL_TO 倍完全显示。
const REVEAL_FROM = 1.4;
const REVEAL_TO = 2.4;

const rgbaCache = new Map();
function rgba(hex, alpha) {
  let rgb = rgbaCache.get(hex);
  if (!rgb) {
    const value = parseInt(hex.slice(1), 16);
    rgb = `${value >> 16}, ${(value >> 8) & 255}, ${value & 255}`;
    rgbaCache.set(hex, rgb);
  }
  return `rgba(${rgb}, ${alpha})`;
}

/**
 * 2D 星空图谱：节点按章节上色并带一圈淡光晕，连线按两端章节色渐变；画面常态静止，
 * 只有沿学习路径飞行时路径上有流动光点。悬停聚焦、标签随缩放淡入、可拖动节点。
 * 全景只显示核心知识点（model.js 的 core），放大镜头、进入章节视图或点亮时其余节点才出现；
 * 隐藏的节点仍参与布局，所以显隐不会让其他节点移动。
 * 不按章节分区，布局只由连线和斥力决定；同章节点连线多，自然会聚在一起。
 * 悬停时直接显示邻居名字，所以不弹提示框。
 * setView 切换全景和章节视图：章节视图只留本章和相连的别章节点并重新排布，退出时节点飞回全景原位。
 * callbacks: onSelect(id)、onBackground()、onHover(id | null)、onDrag(id | null)、
 * onLayoutReady()（首次布局完成、切换视图后布局成形时调用，此时才能按节点位置移动镜头）。
 */
export function createGraph2D(element, callbacks) {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let emphasis = null;
  let litColor = INK;
  let draggingId = null;
  let particles = false;

  const graph = new ForceGraph(element)
    .backgroundColor("rgba(0,0,0,0)")
    .autoPauseRedraw(false)
    .warmupTicks(100)
    .cooldownTicks(120)
    .cooldownTime(1800)
    .d3AlphaMin(0.005)
    .d3AlphaDecay(0.05)
    .d3VelocityDecay(0.65)
    .minZoom(0.3)
    .maxZoom(12)
    .nodeLabel(() => "")
    .nodeCanvasObject((node, context, scale) => drawNode(node, context, scale))
    .nodePointerAreaPaint((node, color, context) => {
      // 隐藏或几乎看不见的节点不响应悬停和点击。
      if ((node.alpha ?? 0) < 0.15) return;
      context.fillStyle = color;
      context.beginPath();
      context.arc(node.x, node.y, radiusOf(node) + 2, 0, Math.PI * 2);
      context.fill();
    })
    .linkCanvasObjectMode(() => "replace")
    .linkCanvasObject((link, context, scale) => drawLink(link, context, scale))
    .onNodeClick(node => callbacks.onSelect(node.id))
    .onNodeHover(node => {
      if (draggingId) return;
      element.style.cursor = node ? "pointer" : "";
      callbacks.onHover(node ? node.id : null);
    })
    .onNodeDrag(node => {
      if (draggingId === node.id) return;
      draggingId = node.id;
      // 冷却后的 alpha 已低于停止阈值，仅重置计时不会让邻居重新运动。
      // 每次开始拖动都重新启动模拟，拖动过程由库维持温度。
      graph.d3ReheatSimulation();
      element.style.cursor = "grabbing";
      callbacks.onDrag(node.id);
    })
    .onNodeDragEnd(node => {
      // 松手后解除鼠标约束，节点与邻居一起回到力学平衡，再随冷却停下。
      node.fx = undefined;
      node.fy = undefined;
      draggingId = null;
      element.style.cursor = "pointer";
      callbacks.onHover(node.id);
      callbacks.onDrag(null);
    })
    .onBackgroundClick(() => callbacks.onBackground())
    .onRenderFramePre((_context, scale) => placeLabels(scale))
    .onRenderFramePost(context => drawLabels(context));

  // 本图谱平均每个节点只有约 3 条关系，比一般 Obsidian 笔记库稀疏得多；
  // 所以连线更短、斥力更弱、中心力更强，让整体收成一团，而不是摊成一棵树。
  // 单章更稀，还会断成几块，章节视图的中心力更强、斥力作用范围更短，断开的小块才不会飘远。
  const FORCES = {
    overview: { gravity: 0.1, chargeRange: 250 },
    chapter: { gravity: 0.22, chargeRange: 120 },
  };
  let forces = FORCES.overview;
  const gravity = alpha => {
    graph.graphData().nodes.forEach(node => {
      node.vx -= node.x * forces.gravity * alpha;
      node.vy -= node.y * forces.gravity * alpha;
    });
  };
  function useForces(next) {
    forces = next;
    graph.d3Force("charge").distanceMax(next.chargeRange);
  }
  graph.d3Force("center", null);
  graph.d3Force("gravity", gravity);
  graph.d3Force("charge").strength(-110).distanceMax(FORCES.overview.chargeRange);
  graph.d3Force("link").distance(26).strength(0.8);

  let full = { nodes: [], links: [] };
  let view = null;          // null 为全景，否则为 { ids, ghosts }
  let overviewScale = null; // 全景镜头的缩放，非核心节点按相对它放大了多少决定显隐
  let saved = null;         // 进入章节视图前的全景坐标，退出时飞回这里
  let timers = [];
  let restoreFrame = 0;

  // 首次布局在后台先算 warmupTicks 步再显示；之后切换视图不预算，节点从原位置动起来。
  // 只在首次布局和切换视图后停下时通知，拖动节点引起的重排不移动镜头。
  let fitted = false;
  let settling = false;
  let releaseOnStop = false;
  graph.onEngineStop(() => {
    if (releaseOnStop) {
      releaseOnStop = false;
      unpinAll();
    }
    if (fitted && !settling) return;
    if (!fitted) graph.warmupTicks(0);
    fitted = true;
    settling = false;
    callbacks.onLayoutReady();
  });

  const endId = end => (typeof end === "object" ? end.id : end);

  function unpinAll() {
    full.nodes.forEach(node => {
      node.fx = undefined;
      node.fy = undefined;
      node.vx = 0;
      node.vy = 0;
    });
  }

  function cancelTransition() {
    timers.forEach(clearTimeout);
    timers = [];
    settling = false;
    releaseOnStop = false;
    cancelAnimationFrame(restoreFrame);
    full.nodes.forEach(node => { node.leaving = false; });
    unpinAll();
  }

  function subset(next) {
    const visible = id => next.ids.has(id) || next.ghosts.has(id);
    return {
      nodes: full.nodes.filter(node => visible(node.id)),
      // 两端都是别章节点的连线和本章无关，不画。
      links: full.links.filter(link => {
        const [source, target] = [endId(link.source), endId(link.target)];
        return visible(source) && visible(target) && (next.ids.has(source) || next.ids.has(target));
      }),
    };
  }

  function enterView(next, shown) {
    if (!saved) saved = new Map(full.nodes.map(node => [node.id, { x: node.x, y: node.y }]));
    view = next;
    full.nodes.forEach(node => { node.ghost = next.ghosts.has(node.id); });
    const data = subset(next);
    const keep = new Set(data.nodes.map(node => node.id));
    // 先让要离开的节点淡出，再换数据；留下的节点从当前位置出发重新排布。
    graph.graphData().nodes.forEach(node => { node.leaving = !keep.has(node.id); });
    timers.push(setTimeout(() => {
      full.nodes.forEach(node => { node.leaving = false; });
      data.nodes.forEach(node => {
        if (!shown.has(node.id)) node.alpha = 0;
        node.vx = 0;
        node.vy = 0;
      });
      useForces(FORCES.chapter);
      graph.graphData(data);
      settling = true;
      timers.push(setTimeout(callbacks.onLayoutReady, 900));
    }, reduceMotion ? 0 : 260));
  }

  // 退出章节视图：节点从当前位置平滑移回全景坐标。换回全量数据会让力导向重新升温，
  // 所以节点一直固定到这轮模拟停下再松开，否则它们会从原位慢慢漂走。
  function leaveView(shown) {
    view = null;
    useForces(FORCES.overview);
    const from = new Map(full.nodes.map(node => [node.id, { x: node.x, y: node.y }]));
    full.nodes.forEach(node => {
      node.ghost = false;
      if (!shown.has(node.id)) node.alpha = 0;
      node.fx = node.x;
      node.fy = node.y;
    });
    graph.graphData(full);
    const start = performance.now();
    const duration = reduceMotion ? 0 : 700;
    const step = now => {
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      const k = 1 - (1 - t) ** 3;
      full.nodes.forEach(node => {
        const a = from.get(node.id);
        const b = saved.get(node.id);
        node.x = node.fx = a.x + (b.x - a.x) * k;
        node.y = node.fy = a.y + (b.y - a.y) * k;
      });
      if (t < 1) {
        restoreFrame = requestAnimationFrame(step);
        return;
      }
      releaseOnStop = true;
      saved = null;
      callbacks.onLayoutReady();
    };
    restoreFrame = requestAnimationFrame(step);
  }

  // 透明度每帧向目标值靠近，聚焦切换是渐变而不是跳变。
  function ease(item, target) {
    item.alpha = item.alpha === undefined || reduceMotion ? target : item.alpha + (target - item.alpha) * 0.16;
    return item.alpha;
  }

  const levelOf = node => (emphasis ? emphasis.level(node) : "normal");

  /** 节点的显示程度 0–1：核心节点、章节视图、点亮的节点和类型筛选命中的节点总是显示，其余随放大浮现。 */
  function reveal(node, level, scale) {
    if (node.core || view || level === "lit" || (level === "normal" && emphasis?.filtered)) return 1;
    if (!overviewScale) return 0;
    const t = (scale / overviewScale - REVEAL_FROM) / (REVEAL_TO - REVEAL_FROM);
    return Math.min(1, Math.max(0, t));
  }

  function drawNode(node, context, scale) {
    // 刚换数据时，渲染循环可能在布局初始化前先画一帧，此时节点还没有坐标。
    if (!Number.isFinite(node.x)) return;
    const level = levelOf(node);
    const radius = radiusOf(node);
    const base = node.leaving ? 0 : level === "dim" ? DIM_NODE : node.ghost && level !== "lit" ? GHOST_NODE : 1;
    const target = base * reveal(node, level, scale);
    const alpha = ease(node, target);
    if (alpha < 0.01) return;
    const lit = level === "lit";
    context.globalAlpha = alpha;

    // 变暗的节点只画实心点：留着光晕会在背景里形成一片片模糊光斑。
    if (level !== "dim") {
      const glow = radius * GLOW_SCALE;
      const halo = context.createRadialGradient(node.x, node.y, radius * 0.8, node.x, node.y, glow);
      halo.addColorStop(0, rgba(node.color, lit ? GLOW_ALPHA * 1.3 : GLOW_ALPHA));
      halo.addColorStop(1, rgba(node.color, 0));
      context.fillStyle = halo;
      context.beginPath();
      context.arc(node.x, node.y, glow, 0, Math.PI * 2);
      context.fill();
    }

    context.fillStyle = node.color;
    context.beginPath();
    context.arc(node.x, node.y, radius, 0, Math.PI * 2);
    context.fill();

    if (emphasis && (node.id === emphasis.selectedId || emphasis.pathEnds.has(node.id))) {
      context.strokeStyle = INK;
      context.lineWidth = 1.4 / scale;
      context.beginPath();
      context.arc(node.x, node.y, radius + 1 + 3 / scale, 0, Math.PI * 2);
      context.stroke();
    }

    context.globalAlpha = 1;
  }

  // 名字在所有节点和连线画完后统一画，压在最上层，不会被后画的节点盖住。
  function drawLabels(context) {
    // 名字用常规字重：深色底上细体笔画发虚，投影时更难认。
    context.textAlign = "center";
    context.textBaseline = "top";
    context.lineJoin = "round";
    context.strokeStyle = LABEL_HALO;
    context.fillStyle = INK;
    graph.graphData().nodes.forEach(node => {
      if (!node.label) return;
      const { size, show } = node.label;
      context.globalAlpha = show * node.alpha;
      context.font = `400 ${size}px ${LABEL_FONT}`;
      context.lineWidth = size * 0.32;
      const y = labelTop(node, size);
      context.strokeText(node.name, node.x, y);
      context.fillText(node.name, node.x, y);
    });
    context.globalAlpha = 1;
  }

  // 名字的字号（世界坐标）和显示程度。屏幕上最多 LABEL_MAX_PX；
  // 点亮、筛选时和核心节点至少 LABEL_FORCED_PX，其余按屏幕字号淡入。
  function labelSpec(node, level, scale) {
    const forced = level === "lit" || (level === "normal" && (emphasis?.filtered || (node.core && !node.ghost)));
    let size = Math.min(labelSize(radiusOf(node)), LABEL_MAX_PX / scale);
    let show = Math.min(1, Math.max(0, (size * scale - LABEL_HIDE_PX) / (LABEL_SHOW_PX - LABEL_HIDE_PX)));
    if (forced) {
      size = Math.max(size, LABEL_FORCED_PX / scale);
      show = 1;
    } else if (level === "dim") {
      show = 0;
    }
    return { size, show };
  }

  // 名字和圆点之间留出约半个字高的空隙。
  const labelTop = (node, size) => node.y + radiusOf(node) + size * 0.6;

  /**
   * 每帧画之前决定哪些名字要画，结果存在 node.label（{ size, show }，不画为 null）。
   * 名字互相重叠时只留优先级高的。
   * 优先级：选中和路径两端 > 点亮 > 核心节点 > 关联多。被挡住的名字放大后有了空间就会出现。
   */
  function placeLabels(scale) {
    const rank = node => {
      if (emphasis && (node.id === emphasis.selectedId || emphasis.pathEnds.has(node.id))) return 3;
      const level = levelOf(node);
      return level === "lit" ? 2 : node.core ? 1 : 0;
    };
    const candidates = [];
    graph.graphData().nodes.forEach(node => {
      node.label = null;
      if (!Number.isFinite(node.x) || (node.alpha ?? 0) < 0.05) return;
      const spec = labelSpec(node, levelOf(node), scale);
      if (spec.show * node.alpha < 0.02) return;
      const { size } = spec;
      // 中文名字按每字一个字号宽估算，不必逐帧测量文字。
      const width = node.name.length * size;
      const top = labelTop(node, size);
      candidates.push({ node, spec, rank: rank(node), box: [node.x - width / 2, top, node.x + width / 2, top + size * 1.15] });
    });
    candidates.sort((a, b) => b.rank - a.rank || b.node.degree - a.node.degree);
    const placed = [];
    const gap = 2 / scale;
    candidates.forEach(({ node, spec, box }) => {
      const hit = placed.some(other => box[0] < other[2] + gap && box[2] + gap > other[0]
        && box[1] < other[3] + gap && box[3] + gap > other[1]);
      if (hit) return;
      node.label = spec;
      placed.push(box);
    });
  }

  function drawLink(link, context, scale) {
    const { source, target } = link;
    if (!Number.isFinite(source.x) || !Number.isFinite(target.x)) return;
    const level = emphasis ? emphasis.linkLevel(link) : "normal";
    const lit = level === "lit";
    const base = source.leaving || target.leaving ? 0
      : level === "dim" ? DIM_LINK : (source.ghost || target.ghost) && !lit ? GHOST_LINK : 1;
    // 连线随两端中较隐的那个节点一起显隐。
    const visible = lit ? 1 : Math.min(reveal(source, levelOf(source), scale), reveal(target, levelOf(target), scale));
    const shown = ease(link, base * visible);
    if (shown < 0.01) return;
    context.globalAlpha = shown;
    if (lit) {
      context.strokeStyle = litColor;
    } else {
      const gradient = context.createLinearGradient(source.x, source.y, target.x, target.y);
      gradient.addColorStop(0, rgba(source.color, LINK_ALPHA));
      gradient.addColorStop(1, rgba(target.color, LINK_ALPHA));
      context.strokeStyle = gradient;
    }
    context.lineWidth = Math.max(0.5, 0.6 / scale) * (lit ? 2 : 1);
    context.beginPath();
    context.moveTo(source.x, source.y);
    context.lineTo(target.x, target.y);
    context.stroke();
    if (lit && particles) drawParticles(link, context, scale);

    if (lit && link.directed) {
      const angle = Math.atan2(target.y - source.y, target.x - source.x);
      const tip = radiusOf(target) + 1;
      const length = Math.max(3, 7 / scale);
      const x = target.x - Math.cos(angle) * tip;
      const y = target.y - Math.sin(angle) * tip;
      context.fillStyle = litColor;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x - Math.cos(angle - 0.4) * length, y - Math.sin(angle - 0.4) * length);
      context.lineTo(x - Math.cos(angle + 0.4) * length, y - Math.sin(angle + 0.4) * length);
      context.fill();
    }
    context.globalAlpha = 1;
  }

  // 一个光点沿连线从起点流向终点，表示学习方向。
  function drawParticles(link, context, scale) {
    if (reduceMotion) return;
    const { source, target } = link;
    const t = (performance.now() / PARTICLE_PERIOD) % 1;
    context.fillStyle = INK;
    context.beginPath();
    context.arc(source.x + (target.x - source.x) * t, source.y + (target.y - source.y) * t, Math.max(0.6, 2.2 / scale), 0, Math.PI * 2);
    context.fill();
  }

  function nodeById(id) {
    return graph.graphData().nodes.find(node => node.id === id);
  }

  // 浮层挡住的边距：缩放按可见区域计算，并把内容中心放到可见区域中央。
  let insets = { left: 0, right: 0, top: 0, bottom: 0 };
  let size = { width: element.clientWidth || 1, height: element.clientHeight || 1 };
  const visibleOffset = () => ({ x: (insets.left - insets.right) / 2, y: (insets.top - insets.bottom) / 2 });

  // trim：横纵两个方向各去掉两端这个比例的节点再取范围，镜头对准主体，零散的边缘节点可以落到屏幕外。
  function fitWithin(nodes, { maxScale = 4, trim = 0, durationMs = 900 } = {}) {
    const placed = nodes.filter(node => Number.isFinite(node.x));
    if (!placed.length) return;
    const margin = 30;
    const span = values => {
      const sorted = values.sort((a, b) => a - b);
      const cut = Math.floor(sorted.length * trim);
      return [sorted[cut], sorted[sorted.length - 1 - cut]];
    };
    const [minX, maxX] = span(placed.map(node => node.x));
    const [minY, maxY] = span(placed.map(node => node.y));
    const pad = Math.max(...placed.map(radiusOf));
    const width = maxX - minX + pad * 2;
    // 底部多留出名字的高度。
    const height = maxY - minY + pad * 2 + 14;
    const room = {
      width: Math.max(120, size.width - insets.left - insets.right - margin * 2),
      height: Math.max(120, size.height - insets.top - insets.bottom - margin * 2),
    };
    const scale = Math.min(maxScale, Math.max(0.3, Math.min(room.width / width, room.height / height)));
    const offset = visibleOffset();
    graph.centerAt((minX + maxX) / 2 - offset.x / scale, (minY + maxY + 14) / 2 - offset.y / scale, durationMs);
    graph.zoom(scale, durationMs);
    return scale;
  }

  return {
    setData(data) {
      cancelTransition();
      full = data;
      view = null;
      saved = null;
      fitted = false;
      graph.graphData(data);
    },
    /** next 为 null 回到全景，否则为 { ids: 本章节点, ghosts: 相连的别章节点 }。 */
    setView(next) {
      if (!next && !view) return;
      cancelTransition();
      const shown = new Set(graph.graphData().nodes.map(node => node.id));
      if (next) enterView(next, shown);
      else leaveView(shown);
    },
    /** 沿学习路径飞行时打开，路径连线上出现流动光点。 */
    setParticles(on) {
      particles = on;
    },
    applyStyle(next) {
      emphasis = next;
      litColor = (next.centerId && nodeById(next.centerId)?.color) || INK;
    },
    focusNode(id, durationMs = 900) {
      const node = nodeById(id);
      if (!node) return;
      const scale = Math.max(graph.zoom(), 2.6);
      const offset = visibleOffset();
      graph.centerAt(node.x - offset.x / scale, node.y - offset.y / scale, durationMs);
      graph.zoom(scale, durationMs);
    },
    fitNodes(ids) {
      const set = new Set(ids);
      fitWithin(graph.graphData().nodes.filter(node => set.has(node.id)));
    },
    fitAll() {
      // 全景按核心节点取景，它们铺满画面、名字不挤；章节视图节点少，完整显示。
      const nodes = graph.graphData().nodes;
      const scale = view
        ? fitWithin(nodes, { maxScale: 3.5 })
        : fitWithin(nodes.filter(node => node.core), { maxScale: 3 });
      if (!view && scale) overviewScale = scale;
    },
    setInsets(next) {
      insets = next;
    },
    resize(width, height) {
      size = { width, height };
      graph.width(width).height(height);
    },
    destroy() {
      cancelTransition();
      graph._destructor();
      element.replaceChildren();
    },
  };
}
