/** 页面缩放的纯逻辑：档位、夹取与滚轮累计，供 store 和测试共用。 */

/** 缩放档位（比例）。1 = 100%，两边留够缩小 / 放大的余量。 */
export const ZOOM_STEPS = [
  0.5,
  0.67,
  0.75,
  0.9,
  1,
  1.1,
  1.25,
  1.5,
  1.75,
  2,
  2.5,
  3,
] as const;

export const MIN_ZOOM = ZOOM_STEPS[0];
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];
export const DEFAULT_ZOOM = 1;

/** 把任意比例夹取到最近的档位；非法值退回 100%。 */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ZOOM;
  let best: number = ZOOM_STEPS[0];
  let bestGap = Math.abs(value - best);
  for (let i = 1; i < ZOOM_STEPS.length; i += 1) {
    const gap = Math.abs(value - ZOOM_STEPS[i]);
    if (gap < bestGap) {
      best = ZOOM_STEPS[i];
      bestGap = gap;
    }
  }
  return best;
}

/** 当前比例所在的档位下标。 */
export function zoomStepIndex(value: number): number {
  const zoom = clampZoom(value);
  return ZOOM_STEPS.indexOf(zoom as (typeof ZOOM_STEPS)[number]);
}

/** 按档位偏移取缩放比例；steps > 0 放大，< 0 缩小。 */
export function stepZoom(value: number, steps: number): number {
  const index = Math.min(
    ZOOM_STEPS.length - 1,
    Math.max(0, zoomStepIndex(value) + Math.trunc(steps)),
  );
  return ZOOM_STEPS[index];
}

/**
 * Windows 上一个滚轮刻度约等于 3 行 / 48 点（触控板按点数连续上报）。
 * 用累计值把两种 deltaMode 都折算成「刻度数」，凑满一格才走一档，
 * 免得触控板每来一个 1px 的事件就放大一次。
 */
const LINES_PER_NOTCH = 3;
const POINTS_PER_NOTCH = 48;

export interface WheelAccumulator {
  /** 未满一格的余量，正负都保留。 */
  rest: number;
  /** 本次应走的档位数（向上滚为正，向下滚为负）。 */
  steps: number;
}

export function accumulateWheel(
  rest: number,
  deltaY: number,
  deltaMode: "points" | "lines",
): WheelAccumulator {
  if (!Number.isFinite(deltaY) || !Number.isFinite(rest)) return { rest: 0, steps: 0 };
  const perNotch = deltaMode === "lines" ? LINES_PER_NOTCH : POINTS_PER_NOTCH;
  // 滚轮向上（deltaY 为负）放大，所以取反。
  const next = rest - deltaY / perNotch;
  const steps = Math.trunc(next);
  return { rest: next - steps, steps };
}

/** 展示用的百分比文本（四舍五入到整数）。 */
export function zoomPercent(value: number): string {
  return `${Math.round(clampZoom(value) * 100)}%`;
}

// ---- 图片缩放与整页缩放的滚轮隔离 ------------------------------------------

let imageWheelClaimed = false;

/** 图片预览处理完 Ctrl+滚轮后声明本次事件已被消费，整页缩放应忽略它。 */
export function claimImageWheel() {
  imageWheelClaimed = true;
  // 事件若没有冒泡到外层，下一个事件循环自动失效，避免误吞下一次整页缩放。
  setTimeout(() => {
    imageWheelClaimed = false;
  }, 0);
}

/** 整页缩放询问本次 Ctrl+滚轮是否已由图片预览消费（消费一次即失效）。 */
export function consumeImageWheelClaim(): boolean {
  if (!imageWheelClaimed) return false;
  imageWheelClaimed = false;
  return true;
}
