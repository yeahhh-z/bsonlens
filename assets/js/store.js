// 全局共享状态 (各模块只读写该对象, 不直接互相引用内部变量)

export const state = {
  apiBase: '',
  workspaceId: '',            // 当前查询窗口标签 id (多窗口状态隔离)
  activePanel: 'find',        // 当前查询窗口内激活的面板 find | agg | stats
  // 连接与元数据
  connections: [],            // GET /api/connections 脱敏列表
  activeConnId: '',           // 当前选中的连接配置 id
  connected: false,           // 当前连接是否已 ping 成功
  serverVersion: '',          // MongoDB 服务端版本
  databases: [],              // [{ name, collections: [{ name, estimated_docs, indexes }] }]
  database: '',               // 当前数据库
  collection: '',             // 当前集合
  schema: null,               // GET /api/schema 原始响应 data
  schemaLoading: false,
  fieldDefs: [],              // 动态字段: [{ name, type, rawType, indexed, count, isDate, large }]
  largeFields: [],            // 采样自动识别的大字段名
  dateFields: [],             // 到期/时间字段名
  indexes: [],                // 当前集合索引
  timeField: '',              // 当前时间窗使用的字段; 空字符串表示不使用时间窗
  writeMode: 'safe',          // 写入安全模式 readonly | safe | free (按连接持久化, 同步到 state)
  // 查询/构建器状态
  winMode: 'relative',        // relative | absolute
  winRel: '1h',
  rootGroup: null,            // 条件构建器根节点
  filterMode: 'builder',      // builder | raw (原始 Filter JSON 生效模式)
  rawFilter: null,            // 已应用的原始 Filter 对象 (null 表示未使用)
  rawFilterText: '',          // 原始 Filter 编辑草稿文本
  aggStages: [],              // 聚合阶段列表
  aggTouched: false,          // 当前窗口是否手工修改过聚合阶段 (false 时随集合默认阶段更新)
  resultState: { find: null, agg: null, stats: null },
  zoneDocs: { find: [], agg: [], stats: [] },
  zoneIds: { find: [], agg: [], stats: [] }, // 每行对应的 Extended JSON _id 字符串
  view: { find: 'table', agg: 'table' },
  colWidths: {},              // 当前集合表格列宽 (px), 支持拖拽调整并持久化
  colOrder: [],               // 当前集合表格列顺序, 支持拖动表头重排并持久化
  colHidden: { find: ['_id'], agg: [] }, // 列显示/隐藏（按区域隔离）
  colPin: { find: '', agg: '' },         // 固定首列（按区域隔离）
  explain: { find: null },    // 当前查找页 Explain 体检状态 { loading, data, error }
  pageSize: 50,               // 查找页每页条数 (20/50/100/200)
  findPage: null,             // 查找页翻页快照 { snapshot, limit, skip, total, atEnd, rows, res }
  drawerWidth: 0,             // 文档详情抽屉宽度 (px)
  drawerCtx: null,            // 抽屉当前上下文 { zone, idx }
  lastDoc: null,
  lastIdJson: null,           // 抽屉当前文档的 Extended JSON _id, 供编辑/删除
};

let uidCounter = 1;
export function nextId() {
  return uidCounter++;
}