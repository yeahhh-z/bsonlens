// 常量与静态元数据定义 (无依赖叶子模块)
// 注意: 字段字典/可用字段完全由登录后自动采样的 schema 决定, 这里不再写死任何集合字段。

export const CUSTOM_FIELD = '__custom__';

export const OPS = [
  { v: 'contains', l: '包含 contains' },
  { v: 'eq', l: '等于 =' },
  { v: 'ne', l: '不等于 ≠' },
  { v: 'gt', l: '大于 >' },
  { v: 'gte', l: '大于等于 ≥' },
  { v: 'lt', l: '小于 <' },
  { v: 'lte', l: '小于等于 ≤' },
  { v: 'in', l: 'in 列表' },
  { v: 'nin', l: 'not in 列表' },
  { v: 'regex', l: '正则（忽略大小写）' },
  { v: 'exists', l: '字段存在 exists' },
];

export const VALUE_TYPES = [
  { v: 'auto', l: '自动' },
  { v: 'string', l: '字符串' },
  { v: 'number', l: '数字' },
  { v: 'bool', l: '布尔' },
  { v: 'null', l: 'null' },
  { v: 'json', l: 'JSON' },
];

export const THEMES = [
  { v: 'dark', l: '夜航 · 深色' },
  { v: 'light', l: '白昼 · 浅色' },
  { v: 'midnight', l: '极夜 · 纯黑' },
  { v: 'sepia', l: '暖纸 · 护眼' },
];

export const PAGE_SIZES = [20, 50, 100, 200];
export const DEFAULT_PAGE_SIZE = 50;

export const ZONE_EL = {
  find: 'findResult',
  agg: 'aggResult',
  stats: 'statsResult',
};

export const ZONE_EMPTY = {
  find: '登录并选择集合后，在右侧配置筛选条件并点击「执行查询」',
  agg: '构造阶段后执行聚合',
  stats: '选择统计方式后执行',
};