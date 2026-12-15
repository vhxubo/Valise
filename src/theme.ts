/** 页面缩放的主题层：把内容区用到的尺寸与字号定义成数字 token，缩放时用 setTheme 统一改写。
 *
 * Tailwind 的命名尺寸在构建期就固定了，不会随 transform 保持清晰；把需要缩放的长度写成
 * `nsh.json` theme 中的 token（如 `z-12`）并在类名里引用（`p-(--z-8)`、`text-(length:--z-12)`），
 * 运行时改 token 即可让所有类按新尺寸原生重新排版与绘制文字。
 */

import { setTheme } from "nsh";

/** 会被缩放的长度 token 的基础值（点）：字号、间距、圆角共用，按倍数统一生成。 */
export const ZOOM_LENGTHS = [2, 3, 4, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 20, 24, 28, 32, 36, 40, 200, 208, 220, 240, 320, 340, 420] as const;

const LIGHT = {
    "background": "#ffffff",
    "foreground": "#0f172a",
    "card": "#ffffff",
    "card-foreground": "#0f172a",
    "popover": "#ffffff",
    "popover-foreground": "#0f172a",
    "primary": "#2563eb",
    "primary-foreground": "#ffffff",
    "secondary": "#f1f5f9",
    "secondary-foreground": "#0f172a",
    "muted": "#f1f5f9",
    "muted-foreground": "#64748b",
    "accent": "#f1f5f9",
    "accent-foreground": "#0f172a",
    "destructive": "#dc2626",
    "destructive-foreground": "#ffffff",
    "border": "#e2e8f0",
    "input": "#cbd5e1",
    "ring": "#2563eb",
    "sidebar": "#f8fafc",
    "sidebar-foreground": "#0f172a",
    "sidebar-primary": "#2563eb",
    "sidebar-primary-foreground": "#ffffff",
    "sidebar-accent": "#eef2f7",
    "sidebar-accent-foreground": "#0f172a",
    "sidebar-border": "#e2e8f0",
    "sidebar-ring": "#2563eb",
    "success": "#16a34a",
    "warning": "#d97706",
    "scrim": "rgba(15, 23, 42, 0.45)",
    "chart-1": "#2563eb",
    "chart-2": "#16a34a",
    "chart-3": "#d97706",
    "chart-4": "#7c3aed",
    "chart-5": "#dc2626",
};

const DARK = {
    "background": "#0b1220",
    "foreground": "#e2e8f0",
    "card": "#101a2e",
    "card-foreground": "#e2e8f0",
    "popover": "#111c32",
    "popover-foreground": "#e2e8f0",
    "primary": "#3b82f6",
    "primary-foreground": "#ffffff",
    "secondary": "#1e293b",
    "secondary-foreground": "#e2e8f0",
    "muted": "#17233a",
    "muted-foreground": "#94a3b8",
    "accent": "#1c2a44",
    "accent-foreground": "#f1f5f9",
    "destructive": "#f87171",
    "destructive-foreground": "#450a0a",
    "border": "#1f2d45",
    "input": "#334155",
    "ring": "#60a5fa",
    "sidebar": "#0e1729",
    "sidebar-foreground": "#e2e8f0",
    "sidebar-primary": "#3b82f6",
    "sidebar-primary-foreground": "#ffffff",
    "sidebar-accent": "#1a2740",
    "sidebar-accent-foreground": "#f1f5f9",
    "sidebar-border": "#1b2840",
    "sidebar-ring": "#60a5fa",
    "success": "#4ade80",
    "warning": "#fbbf24",
    "scrim": "rgba(2, 6, 23, 0.6)",
    "chart-1": "#60a5fa",
    "chart-2": "#4ade80",
    "chart-3": "#fbbf24",
    "chart-4": "#a78bfa",
    "chart-5": "#f87171",
};

/** 数值保留三位小数，避免 9 * 1.1 这类浮点误差写进 token。 */
function px(value: number): string {
  return `${Math.round(value * 1000) / 1000}px`;
}

/** 生成指定缩放比例下的完整主题（setTheme 需要整份主题，不能只传改动的 token）。 */
export function themeForZoom(value: number) {
  const factor = Number.isFinite(value) && value > 0 ? value : 1;
  const theme: Record<string, string> = { radius: "10px" };
  for (const length of ZOOM_LENGTHS) {
    theme[`z-${length}`] = px(length * factor);
  }
  return {
    cssVars: {
      theme,
      light: LIGHT,
      dark: DARK,
    },
  };
}

/** 切换内容区的缩放主题：引用 token 的类名会立即按新尺寸重新解析。 */
export function applyZoomTheme(value: number): void {
  setTheme(themeForZoom(value));
}
