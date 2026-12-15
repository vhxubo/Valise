/** 一些小工具：类名拼接、字节/时间格式化。 */

/** 弹层默认落在根视图左上角；铺满根视图再用 flex 居中，box-none 让遮罩还能收到点击。 */
export const CENTER_LAYER_STYLE = {
  position: "absolute" as const,
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  pointerEvents: "box-none" as const,
};

export function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((p) => !!p).join(" ");
}

export function formatBytes(n: number): string {
  if (!n || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** 把异常折成一句可读的话（去掉 `Error: ` 前缀）。 */
export function errText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/^Error:\s*/, "").trim();
}

export function shortPath(p: string, max = 46): string {
  if (p.length <= max) return p;
  return `${p.slice(0, 12)}…${p.slice(p.length - (max - 14))}`;
}

/** 只保留路径最后 `levels` 级目录（盘符不算一级），前面用 `…\` 省略：窄侧栏里优先看到末两级。 */
export function pathTail(p: string, levels = 2): string {
  const normalized = p.replace(/\//g, "\\");
  const parts = normalized.replace(/^[A-Za-z]:/, "").split("\\").filter((x) => x.length > 0);
  if (parts.length <= levels) return normalized;
  return `…\\${parts.slice(-levels).join("\\")}`;
}

/**
 * 按前序深度列表算出「树状前缀」。
 *
 * `items` 必须按深度优先顺序排列，`depthOf` 返回每项在树里的层级（0 为顶层）。
 * 返回的前缀用 `├─` / `└─` / `│` 拼成，配合等宽字体即可画出层级线；
 * 顶层项前缀为空串。父级是否需要画竖线，取决于它是不是同级里的最后一个，
 * 所以要往后看第一个 `depth <= 当前` 的兄弟才能判定。
 */
export function treePrefixes<T>(items: T[], depthOf: (item: T) => number): string[] {
  const depths = items.map(depthOf);
  const lastAt: boolean[] = [];
  const out: string[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const d = Math.max(0, depths[i]);
    let isLast = true;
    for (let j = i + 1; j < items.length; j += 1) {
      if (depths[j] < d) break;
      if (depths[j] === d) {
        isLast = false;
        break;
      }
    }
    lastAt[d] = isLast;
    if (d === 0) {
      out.push("");
      continue;
    }
    let prefix = "";
    // 顶层（depth 0）不画连接线，所以竖线只从 depth 1 的祖先开始算：
    // 第 k 段对应「深度 k 的祖先是不是同级最后一个」。
    for (let k = 1; k < d; k += 1) prefix += lastAt[k] ? "   " : "│  ";
    out.push(`${prefix}${isLast ? "└─ " : "├─ "}`);
  }
  return out;
}

/**
 * 双击判定。
 *
 * 平台的 `clickCount` 是主依据（Windows 后端会给），但个别后端 / 无头宿主只报 1，
 * 所以再按「同一行 500ms 内连按两次」兜一层：`prev` 由调用方按行持有。
 * 命中后把时间戳清零，避免连按三下触发两次打开。
 */
export function isDoubleClick(
  prev: { at: number; key: string },
  key: string,
  clickCount: number,
): boolean {
  const now = Date.now();
  const hit = clickCount >= 2 || (prev.key === key && now - prev.at < 500);
  prev.at = hit ? 0 : now;
  prev.key = key;
  return hit;
}
