export interface Env {
  /** Cloudflare D1 数据库绑定（bnmb-db） */
  DB: D1Database;
  /**
   * 语法题库数据库绑定（bnmb-edu，与用户数据分离）。
   * 语法集内容只存放在这里、不打包进前端；未配置时语法接口返回 503。
   */
  EDU_DB?: D1Database;
  /** 生产环境允许的前端来源，如 https://bnmb.example.com；未设置时仅允许本机来源 */
  APP_ORIGIN?: string;
  /** 可选：PBKDF2 迭代次数（默认 600000，最低 100000）。免费版 Workers CPU 受限时可下调。 */
  PBKDF2_ITERATIONS?: string;
  /** 可选：敏感词库（逗号或换行分隔），通过 Secret 配置，不写入源码 */
  SENSITIVE_WORDS?: string;
}
