// 星空配色：每章一个颜色，图谱节点、章节列表、详情卡、搜索结果都按章节取色。
// 九个颜色（对应教材九章）饱和度压低、明度接近，在深蓝底上清楚但不刺眼，靠色相区分。
const CHAPTER_COLORS = ["#5b8def", "#3fbf9b", "#e0a54a", "#9a7fe0", "#e06b8b", "#3fb5cf", "#a9c15a", "#e08a62", "#c97fc4"];

export const chapterColor = order => CHAPTER_COLORS[(order - 1) % CHAPTER_COLORS.length];

export const VALUE_KIND_LABELS = { scalar: "标量", vector: "矢量" };
