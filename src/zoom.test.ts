// 页面缩放档位与滚轮折算的纯函数测试。
import { expect, test } from "nsh/test";

import {
  accumulateWheel,
  claimImageWheel,
  clampZoom,
  consumeImageWheelClaim,
  stepZoom,
  zoomPercent,
  ZOOM_STEPS,
} from "./zoom";

test("缩放比例夹取到最近档位", () => {
  expect(clampZoom(1)).toBe(1);
  expect(clampZoom(1.12)).toBe(1.1);
  expect(clampZoom(0.3)).toBe(0.5);
  expect(clampZoom(9)).toBe(3);
  expect(clampZoom(Number.NaN)).toBe(1);
});

test("按档位缩放并在两端停住", () => {
  expect(stepZoom(1, 1)).toBe(1.1);
  expect(stepZoom(1, 2)).toBe(1.25);
  expect(stepZoom(1, -1)).toBe(0.9);
  expect(stepZoom(0.5, -5)).toBe(0.5);
  expect(stepZoom(3, 5)).toBe(3);
  expect(stepZoom(1, 0)).toBe(1);
  expect(ZOOM_STEPS.length).toBeGreaterThan(5);
});

test("滚轮按刻度折算，凑满一格才走一档", () => {
  // Windows 上一个刻度约 3 行；向上滚（负 delta）放大。
  expect(accumulateWheel(0, -3, "lines")).toEqual({ rest: 0, steps: 1 });
  expect(accumulateWheel(0, 3, "lines")).toEqual({ rest: 0, steps: -1 });

  // 触控板按点上报：12 + 12 + 12 + 12 = 48 点才是一格。
  let state = accumulateWheel(0, -12, "points");
  expect(state.steps).toBe(0);
  state = accumulateWheel(state.rest, -12, "points");
  expect(state.steps).toBe(0);
  state = accumulateWheel(state.rest, -12, "points");
  expect(state.steps).toBe(0);
  state = accumulateWheel(state.rest, -12, "points");
  expect(state.steps).toBe(1);
  expect(state.rest).toBe(0);
});

test("百分比展示", () => {
  expect(zoomPercent(1)).toBe("100%");
  expect(zoomPercent(1.25)).toBe("125%");
  expect(zoomPercent(0.67)).toBe("67%");
});

test("图片滚轮消费标志只生效一次", () => {
  expect(consumeImageWheelClaim()).toBe(false);
  claimImageWheel();
  // 同一次事件冒泡到整页缩放壳时消费一次即失效。
  expect(consumeImageWheelClaim()).toBe(true);
  expect(consumeImageWheelClaim()).toBe(false);
});
