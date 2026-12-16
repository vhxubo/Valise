/** 通用弹层：消息框、单行输入、选项列表、轻提示。 */

import { Scroll, Text, View, signal } from "nsh";
import { Button, Dialog, Input } from "nsh/base";

import {
  cancelRepoPick,
  clearRepoSelection,
  commitRepoPick,
  dialog,
  notice,
  picker,
  prompt,
  repoChecked,
  repoCheckedCount,
  repoFlatNodes,
  repoPick,
  selectAllRepos,
  toggleRepoExpand,
  toggleRepoNode,
  zipProgress,
  zipProgressOpen,
} from "../store";
import { CENTER_LAYER_STYLE, cls, shortPath } from "../ui";
import { tip } from "../tip";

const CARD = "w-[520px] gap-3 rounded-xl border border-border bg-card p-3 shadow-2xl";

const REPO_CARD = "w-[600px] gap-2 rounded-xl border border-border bg-card p-3 shadow-2xl";

const BTN_PRIMARY =
  "h-7 items-center justify-center rounded-md bg-primary px-3 hover:bg-primary/90 active:bg-primary/80";
const BTN_OUTLINE =
  "h-7 items-center justify-center rounded-md border border-border bg-background px-3 hover:bg-accent active:bg-accent/70";
const BTN_DESTRUCTIVE =
  "h-7 items-center justify-center rounded-md bg-destructive px-3 hover:bg-destructive/90 active:bg-destructive/80";

/** 仓库类型徽标配色（与左栏一致）。 */
function kindTone(kind: string): string {
  const k = kind.toLowerCase();
  if (k === "git") return "bg-warning/15";
  if (k === "svn") return "bg-primary/10";
  return "bg-muted";
}

function kindText(kind: string): string {
  const k = kind.toLowerCase();
  if (k === "git") return "text-warning";
  if (k === "svn") return "text-primary";
  return "text-muted-foreground";
}

export function Dialogs() {
  return (
    <View>
      {/* 消息框 */}
      {dialog() ? (
        <Dialog
          open
          backdropClass="bg-scrim"
          style={CENTER_LAYER_STYLE}
          onOpenChange={(e) => {
            if (!e.open) dialog.set(null);
          }}
        >
          <View class={CARD}>
            <View class="flex-row items-center gap-2.5">
              <View
                class={cls(
                  "size-6 shrink-0 items-center justify-center rounded-full",
                  dialog()!.tone === "error"
                    ? "bg-destructive/10"
                    : dialog()!.tone === "warning"
                      ? "bg-warning/15"
                      : "bg-primary/10",
                )}
              >
                <Text
                  class={cls(
                    "text-[12px] font-bold",
                    dialog()!.tone === "error"
                      ? "text-destructive"
                      : dialog()!.tone === "warning"
                        ? "text-warning"
                        : "text-primary",
                  )}
                >
                  {dialog()!.tone === "info" ? "i" : "!"}
                </Text>
              </View>
              <Text
                class={cls(
                  "flex-1 text-[13px] font-semibold",
                  dialog()!.tone === "error" ? "text-destructive" : "text-foreground",
                )}
              >
                {dialog()!.title}
              </Text>
            </View>
            <Text class="text-[11px] leading-relaxed text-muted-foreground">{dialog()!.body}</Text>
            <View class="flex-row justify-end gap-2">
              {dialog()!.onConfirm ? (
                <>
                  <Button testID="dialog-cancel" class={BTN_OUTLINE} onPress={() => dialog.set(null)}>
                    <Text class="text-[12px] font-medium text-foreground">取消</Text>
                  </Button>
                  <Button
                    testID="dialog-confirm"
                    class={dialog()!.tone === "warning" ? BTN_DESTRUCTIVE : BTN_PRIMARY}
                    onPress={() => {
                      const act = dialog()?.onConfirm;
                      dialog.set(null);
                      act?.();
                    }}
                  >
                    <Text class="text-[12px] font-medium text-primary-foreground">
                      {dialog()!.confirmLabel || "确认"}
                    </Text>
                  </Button>
                </>
              ) : (
                <Button class={BTN_PRIMARY} onPress={() => dialog.set(null)}>
                  <Text class="text-[12px] font-medium text-primary-foreground">知道了</Text>
                </Button>
              )}
            </View>
          </View>
        </Dialog>
      ) : null}

      {/* 单行输入 */}
      {prompt() ? <PromptBox /> : null}

      {/* 选项列表 */}
      {picker() ? <PickerBox /> : null}

      {/* 仓库层级选择 */}
      {repoPick() ? <RepoPickBox /> : null}

      {/* 压缩进度：可见性单独订阅，进度数值变化不重建弹窗 */}
      {zipProgressOpen() ? <ZipProgressBox /> : null}

      {/* 轻提示 */}
      {notice() ? (
        <View class="absolute bottom-10 right-6 max-w-[420px]">
          <View
            class={cls(
              "flex-row items-center gap-1.5 rounded-lg border px-3 py-2 shadow-2xl",
              notice()!.tone === "error"
                ? "border-destructive/30 bg-destructive/10"
                : "border-border bg-popover",
            )}
          >
            <View
              class={cls(
                "size-2 shrink-0 rounded-full",
                notice()!.tone === "error" ? "bg-destructive" : "bg-success",
              )}
            />
            <Text
              class={cls(
                "text-[11px]",
                notice()!.tone === "error" ? "text-destructive" : "text-popover-foreground",
              )}
            >
              {notice()!.text}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** 压缩进度条：百分比按文件数算；扫描阶段总量未知时用不确定态（条纹滚动感用文字说明代替）。 */
function ZipProgressBox() {
  // 进度值必须在 JSX 表达式里读取：提前取成 const 会定格在弹窗创建那一刻。
  // 可见性已由 zipProgressOpen 单独订阅，这里数值更新只改文本 / 宽度，不重建 Dialog。
  const scanning = () => {
    const p = zipProgress();
    return !p || p.phase === "scan" || p.total === 0;
  };
  const pct = () => {
    const p = zipProgress();
    if (!p || scanning()) return 0;
    return Math.min(100, Math.round((p.done / p.total) * 100));
  };
  const label = () => {
    const p = zipProgress();
    if (!p || scanning()) return "正在扫描文件…";
    if (p.phase === "done") return "压缩完成";
    if (p.phase === "error") return "压缩失败";
    return `正在压缩 ${p.done} / ${p.total} 个文件`;
  };
  const current = () => zipProgress()?.current || "\u00a0";
  return (
    <Dialog open animation="none" backdropClass="bg-scrim" style={CENTER_LAYER_STYLE}>
      <View class={CARD} testID="zip-progress">
        <View class="gap-1">
          <Text class="text-[13px] font-semibold text-foreground">压缩到 zip</Text>
          <Text testID="zip-progress-label" class="text-[11px] text-muted-foreground">
            {label()}
          </Text>
        </View>
        <View class="h-2 overflow-hidden rounded-full bg-muted" testID="zip-progress-track">
          <View
            class="h-full rounded-full bg-primary"
            style={{ width: `${pct()}%` }}
            testID="zip-progress-fill"
          />
        </View>
        <Text
          testID="zip-progress-current"
          class="text-[11px] text-muted-foreground truncate"
          tooltip={tip(current())}
        >
          {current()}
        </Text>
      </View>
    </Dialog>
  );
}

function PromptBox() {
  const state = prompt()!;
  const draft = signal(state.value);
  const submit = () => {
    const v = draft().trim();
    if (!v) return;
    prompt.set(null);
    state.onSubmit(v);
  };
  return (
    <Dialog
      open
      backdropClass="bg-scrim"
      style={CENTER_LAYER_STYLE}
      onOpenChange={(e) => {
        if (!e.open) prompt.set(null);
      }}
    >
      <View class={CARD}>
        <View class="gap-1">
          <Text class="text-[13px] font-semibold text-foreground">{state.title}</Text>
          <Text class="text-[11px] text-muted-foreground">{state.label}</Text>
        </View>
        <Input
          testID="prompt-input"
          class="h-8 rounded-md border border-input bg-background px-2 text-[12px] text-foreground"
          value={draft()}
          placeholder={state.placeholder}
          autoFocus
          onChange={(e) => draft.set(e.value)}
          onSubmit={submit}
        />
        <View class="flex-row justify-end gap-2">
          <Button class={BTN_OUTLINE} onPress={() => prompt.set(null)}>
            <Text class="text-[12px] font-medium text-foreground">取消</Text>
          </Button>
          <Button testID="prompt-confirm" class={BTN_PRIMARY} onPress={submit}>
            <Text class="text-[12px] font-medium text-primary-foreground">{state.confirm}</Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}

function PickerBox() {
  const state = picker()!;
  return (
    <Dialog
      open
      backdropClass="bg-scrim"
      style={CENTER_LAYER_STYLE}
      onOpenChange={(e) => {
        if (!e.open) picker.set(null);
      }}
    >
      <View class={CARD}>
        <View class="gap-1">
          <Text class="text-[13px] font-semibold text-foreground">{state.title}</Text>
          <Text class="text-[11px] text-muted-foreground">{state.body}</Text>
        </View>
        <View class="max-h-[300px] gap-1">
          <Each of={state.options}>
            {(o) => (
              <View
                class="flex-row items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1.5 hover:border-primary/40 hover:bg-primary/5 active:bg-primary/10"
                onPress={() => {
                  picker.set(null);
                  state.onPick(o().id);
                }}
              >
                <Text class="text-[11px] font-medium text-foreground">{o().label}</Text>
                <View class="flex-1" />
                <Text class="text-[10px] text-muted-foreground">{o().hint}</Text>
              </View>
            )}
          </Each>
        </View>
        <View class="flex-row justify-end">
          <Button class={BTN_OUTLINE} onPress={() => picker.set(null)}>
            <Text class="text-[12px] font-medium text-foreground">取消</Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}

/** 层级选择：按发现树展示，勾选父级即覆盖其下所有嵌套项目。 */
function RepoPickBox() {
  const state = repoPick()!;
  // 勾选态单独一个信号：改它不会让 repoPick 换引用，弹窗也就不会重建（动画不会重播）。
  const isChecked = (id: string) => repoChecked().includes(id);
  return (
    <Dialog
      open
      backdropClass="bg-scrim"
      style={CENTER_LAYER_STYLE}
      onOpenChange={(e) => {
        if (!e.open) cancelRepoPick();
      }}
    >
      <View class={REPO_CARD}>
        <View class="gap-1">
          <Text class="text-[13px] font-semibold text-foreground">
            {state.truncated ? "发现项目 / 仓库（部分）" : "发现项目 / 仓库"}
          </Text>
          <Text class="text-[10px] leading-relaxed text-muted-foreground">
            {`从「${state.groupName}」中自动识别出 ${repoFlatNodes().length} 项：版本库、monorepo 工作区和有项目清单的目录会各自成节点，中间的空目录直接省略（层级自动收敛，无需设置）。勾选父级即搜索其下所有子级。已选 ${repoCheckedCount()} / ${repoFlatNodes().length} 个。`}
          </Text>
        </View>
        {state.invalid.length > 0 ? (
          <Text class="text-[10px] text-destructive">
            {`已忽略 ${state.invalid.length} 个非文件夹项。`}
          </Text>
        ) : null}
        <Scroll class="max-h-[340px] gap-0 rounded-md border border-border bg-muted/30 p-1">
          <Each of={repoFlatNodes()}>
            {(entry) => {
              const node = entry().node;
              // 勾选态必须在 JSX 表达式里读：提前取成 `const checked = ...` 只会定格在
              // 行创建的那一刻，之后改 repoChecked 不会重绘（而重绘整行又会让弹窗动画重播）。
              return (
                <View
                  testID={`repo-node-${node.name}`}
                  role="checkbox"
                  accessibilityState={{ checked: isChecked(node.id) }}
                  class={cls(
                    "flex-row items-center gap-1.5 rounded-md border px-1.5 py-1",
                    isChecked(node.id)
                      ? "border-primary/40 bg-primary/10"
                      : "border-transparent hover:bg-accent/60",
                  )}
                  onPress={() => toggleRepoNode(node.id)}
                >
                  <View
                    class={cls(
                      "size-3.5 shrink-0 items-center justify-center rounded-[3px] border",
                      isChecked(node.id)
                        ? "border-primary bg-primary"
                        : "border-input bg-card",
                    )}
                  >
                    {isChecked(node.id) ? (
                      <Text class="text-[9px] font-bold text-primary-foreground">✓</Text>
                    ) : null}
                  </View>
                  <Text class="shrink-0 font-mono text-[11px] text-muted-foreground">
                    {entry().prefix}
                  </Text>
                  {entry().hasChildren ? (
                    <View
                      class="rounded px-1 py-0.5 hover:bg-accent"
                      onPress={() => toggleRepoExpand(node.id)}
                    >
                      <Text class="text-[11px] text-muted-foreground">
                        {entry().expanded ? "▾" : "▸"}
                      </Text>
                    </View>
                  ) : null}
                  <View class={cls("shrink-0 rounded px-1 py-px", kindTone(node.kind))}>
                    <Text class={cls("text-[9px] font-semibold uppercase", kindText(node.kind))}>
                      {node.kind}
                    </Text>
                  </View>
                  <View class="flex-1 gap-0" style={{ minWidth: 0 }}>
                    <Text class="text-[11px] font-medium text-foreground truncate">{node.name}</Text>
                    <Text class="text-[10px] text-muted-foreground truncate">
                      {node.reason ? `${node.reason} · ` : ""}
                      {node.rel === "." ? shortPath(node.path, 46) : node.rel}
                    </Text>
                  </View>
                </View>
              );
            }}
          </Each>
        </Scroll>
        <View class="flex-row items-center gap-1">
          <View class="rounded px-1.5 py-0.5 hover:bg-accent" onPress={() => selectAllRepos()}>
            <Text class="text-[10px] font-medium text-primary">全选</Text>
          </View>
          <View class="rounded px-1.5 py-0.5 hover:bg-accent" onPress={() => clearRepoSelection()}>
            <Text class="text-[10px] text-muted-foreground">清空</Text>
          </View>
          <View class="flex-1" />
          <Button class={BTN_OUTLINE} onPress={() => cancelRepoPick()}>
            <Text class="text-[12px] font-medium text-foreground">取消</Text>
          </Button>
          <Button testID="repo-pick-confirm" class={BTN_PRIMARY} onPress={() => commitRepoPick()}>
            <Text class="text-[12px] font-medium text-primary-foreground">绑定选中项</Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}
