/** 设置面板：工具路径、终端 shell、搜索参数、管理员后缀白名单、自定义右键菜单与 Agent。 */

import { Scroll, Text, View, signal } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import { promptForUpdate } from "nsh/updater";
import type { CustomAgent, CustomMenu, Settings } from "valise-native";

import {
  agents,
  config,
  refreshAgents,
  saveAgents,
  saveMenus,
  saveSettings,
  showSettings,
  tools,
} from "../store";
import { CENTER_LAYER_STYLE, cls, shortPath } from "../ui";
import { tip } from "../tip";

const CARD = "w-[720px] gap-3 rounded-xl border border-border bg-card p-3 shadow-2xl";
const INPUT =
  "h-8 rounded-md border border-input bg-background px-2 text-[12px] text-foreground";
const AREA =
  "h-20 rounded-md border border-input bg-background px-2 py-1.5 text-[11px] leading-relaxed text-foreground";
const BTN_PRIMARY =
  "h-7 items-center justify-center rounded-md bg-primary px-3 hover:bg-primary/90 active:bg-primary/80";
const BTN_OUTLINE =
  "h-7 items-center justify-center rounded-md border border-border bg-background px-3 hover:bg-accent active:bg-accent/70";

function lines(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\n,;]+/)) {
    const v = part.trim().replace(/^\./, "");
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

function intOr(text: string, fallback: number, min: number, max: number): number {
  const n = parseInt(text.trim(), 10);
  if (isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function Field(props: { label: string; hint?: string; children: any }) {
  return (
    <View class="gap-1">
      <Text class="text-[11px] font-medium text-foreground">{props.label}</Text>
      {props.hint ? <Text class="text-[10px] text-muted-foreground">{props.hint}</Text> : null}
      {props.children}
    </View>
  );
}

function SwitchRow(props: { label: string; hint: string; value: () => boolean; onChange: (v: boolean) => void }) {
  return (
    <View
      class="flex-row items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 hover:bg-accent/40"
      onPress={() => props.onChange(!props.value())}
    >
      <View class="flex-1 gap-0.5">
        <Text class="text-[11px] font-medium text-foreground">{props.label}</Text>
        <Text class="text-[10px] text-muted-foreground">{props.hint}</Text>
      </View>
      <View
        class={cls(
          "h-5 w-9 flex-row rounded-full p-0.5",
          props.value() ? "justify-end bg-primary" : "justify-start bg-muted",
        )}
      >
        <View class="size-4 rounded-full bg-background" />
      </View>
    </View>
  );
}

/** 分段控件的一段（与主界面同一种样式）。 */
function Tab(props: { active: boolean; label: string; onPress: () => void; testID?: string }) {
  return (
    <View
      testID={props.testID}
      class={cls("rounded px-1.5 py-0.5", props.active ? "bg-card shadow-sm" : "hover:bg-accent/70")}
      onPress={props.onPress}
    >
      <Text
        class={cls(
          "text-[11px]",
          props.active ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** 工具探测结果的一行状态：彩色圆点 + 说明。 */
function StatusLine(props: { ok: boolean; text: string }) {
  return (
    <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
      <View class={cls("size-1.5 shrink-0 rounded-full", props.ok ? "bg-success" : "bg-destructive")} />
      <View class="flex-1" style={{ minWidth: 0 }}>
        <Text
          tooltip={tip(props.text)}
          class={cls("text-[10px] truncate", props.ok ? "text-muted-foreground" : "text-destructive")}
        >
          {props.text}
        </Text>
      </View>
    </View>
  );
}

export function SettingsPanel() {
  const cfg = config()!;
  const s: Settings = cfg.settings;
  const tab = signal<"search" | "terminal" | "admin" | "menus" | "agents">("search");

  const fdPath = signal(s.fdPath);
  const rgPath = signal(s.rgPath);
  const wincPath = signal(s.wincPath);
  const folderZipReplacerPath = signal(s.folderZipReplacerPath);
  const openWith = signal(s.openWith);
  const wincFresh = signal(s.wincFresh);
  const excludes = signal(s.excludeDirs.join("\n"));
  const maxSize = signal(String(s.maxFileSizeMb));
  const maxResults = signal(String(s.maxResults));
  const maxMatches = signal(String(s.maxMatchesPerFile));
  const adminExts = signal(s.adminExtensions.join(", "));
  const respectIgnore = signal(s.respectIgnore);
  const followLinks = signal(s.followSymlinks);
  const defaultMode = signal(s.defaultMode === "files" || s.defaultMode === "text" ? s.defaultMode : "vcs");
  const defaultView = signal(s.defaultView === "tree" ? "tree" : "flat");
  const SHELL_MODES = ["auto", "pwsh7", "powershell", "cmd", "custom"];
  const terminalShell = signal(SHELL_MODES.includes(s.terminalShell) ? s.terminalShell : "auto");
  const terminalShellPath = signal(s.terminalShellPath);

  const menus = signal<CustomMenu[]>([...cfg.menus]);
  const editing = signal<string | null>(null);
  const customAgents = signal<CustomAgent[]>([...cfg.agents]);

  const close = () => showSettings.set(false);

  const save = () => {
    const next: Settings = {
      ...s,
      fdPath: fdPath().trim(),
      rgPath: rgPath().trim(),
      wincPath: wincPath().trim(),
      folderZipReplacerPath: folderZipReplacerPath().trim(),
      openWith: openWith() === "default" ? "default" : "winc",
      wincFresh: wincFresh(),
      excludeDirs: lines(excludes()),
      maxFileSizeMb: intOr(maxSize(), 2, 1, 512),
      adminExtensions: lines(adminExts()).map((x) => x.toLowerCase()),
      maxResults: intOr(maxResults(), 500, 20, 5000),
      maxMatchesPerFile: intOr(maxMatches(), 5, 1, 50),
      respectIgnore: respectIgnore(),
      followSymlinks: followLinks(),
      defaultMode: defaultMode(),
      defaultView: defaultView(),
      terminalShell: terminalShell(),
      terminalShellPath: terminalShellPath().trim(),
    };
    saveSettings(next);
  };

  const saveAllMenus = () => saveMenus(menus());

  const patchMenu = (id: string, patch: Partial<CustomMenu>) => {
    menus.set(menus().map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const addMenu = () => {
    const id = `m${Date.now().toString(36)}`;
    menus.set([
      ...menus(),
      {
        id,
        label: "新菜单项",
        target: "file",
        extensions: [],
        template: "notepad.exe \"{file}\"",
        mode: "shell",
        enabled: true,
      },
    ]);
    editing.set(id);
  };

  const removeMenu = (id: string) => {
    menus.set(menus().filter((m) => m.id !== id));
    if (editing() === id) editing.set(null);
  };

  const patchAgent = (id: string, patch: Partial<CustomAgent>) => {
    customAgents.set(customAgents().map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const addAgent = () => {
    const id = `a${Date.now().toString(36)}`;
    customAgents.set([
      ...customAgents(),
      {
        id,
        name: "新 Agent",
        kind: "cli",
        command: "",
        args: "{prompt}",
        enabled: true,
      },
    ]);
  };

  const removeAgent = (id: string) => {
    customAgents.set(customAgents().filter((a) => a.id !== id));
  };

  const saveAllAgents = () => saveAgents(customAgents());

  return (
    <Dialog open backdropClass="bg-scrim" style={CENTER_LAYER_STYLE} onOpenChange={(e) => !e.open && close()}>
      <View class={CARD}>
        <View class="flex-row items-center gap-2">
          <View class="gap-0" style={{ minWidth: 0 }}>
            <Text class="text-[13px] font-semibold text-foreground">设置</Text>
            <Text class="font-mono text-[10px] text-muted-foreground truncate">
              {tools()?.configPath ?? ""}
            </Text>
          </View>
          <View class="flex-1" />
          <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
            <Tab active={tab() === "search"} label="搜索" onPress={() => tab.set("search")} />
            <Tab testID="settings-tab-terminal" active={tab() === "terminal"} label="终端" onPress={() => tab.set("terminal")} />
            <Tab testID="settings-tab-admin" active={tab() === "admin"} label="管理员" onPress={() => tab.set("admin")} />
            <Tab testID="settings-tab-menus" active={tab() === "menus"} label="右键菜单" onPress={() => tab.set("menus")} />
            <Tab testID="settings-tab-agents" active={tab() === "agents"} label="Agent" onPress={() => tab.set("agents")} />
          </View>
        </View>

        <Scroll class="max-h-[460px]">
          {tab() === "search" ? (
            <View class="gap-2 pr-1">
              <View class="flex-row gap-2">
                <View class="flex-1 gap-1">
                  <Field label="fd.exe 路径" hint="留空自动检测 PATH / scoop / winget">
                    <Input class={INPUT} value={fdPath()} onChange={(e) => fdPath.set(e.value)} placeholder="C:\\tools\\fd.exe" />
                  </Field>
                  <StatusLine
                    ok={!!tools()?.fd.available}
                    text={
                      tools()?.fd.available
                        ? `✓ ${tools()!.fd.version} — ${shortPath(tools()!.fd.path, 36)}`
                        : "✗ 未找到"
                    }
                  />
                </View>
                <View class="flex-1 gap-1">
                  <Field label="rg.exe 路径" hint="留空自动检测">
                    <Input class={INPUT} value={rgPath()} onChange={(e) => rgPath.set(e.value)} placeholder="C:\\tools\\rg.exe" />
                  </Field>
                  <StatusLine
                    ok={!!tools()?.rg.available}
                    text={
                      tools()?.rg.available
                        ? `✓ ${tools()!.rg.version} — ${shortPath(tools()!.rg.path, 36)}`
                        : "✗ 未找到"
                    }
                  />
                </View>
              </View>

              <View class="gap-1.5 rounded-lg border border-border bg-muted/30 p-2">
                <Text class="text-[11px] font-medium text-foreground">默认视图</Text>
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[10px] text-muted-foreground">启动时默认模式</Text>
                  <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                    <Tab testID="settings-mode-vcs" active={defaultMode() === "vcs"} label="变更工作区" onPress={() => defaultMode.set("vcs")} />
                    <Tab testID="settings-mode-files" active={defaultMode() === "files"} label="文件名" onPress={() => defaultMode.set("files")} />
                    <Tab testID="settings-mode-text" active={defaultMode() === "text"} label="文本" onPress={() => defaultMode.set("text")} />
                  </View>
                  <View class="flex-1" />
                </View>
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[10px] text-muted-foreground">结果展示方式</Text>
                  <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                    <Tab testID="settings-view-tree" active={defaultView() === "tree"} label="树状" onPress={() => defaultView.set("tree")} />
                    <Tab testID="settings-view-flat" active={defaultView() === "flat"} label="平铺" onPress={() => defaultView.set("flat")} />
                  </View>
                  <View class="flex-1" />
                  <Text class="text-[10px] text-muted-foreground">右侧工具条可随时切换</Text>
                </View>
                <Text class="text-[10px] leading-relaxed text-muted-foreground">
                  树状 / 平铺对所有搜索数据生效：文件名结果、文本结果、变更工作区与历史文件列表。
                </Text>
              </View>

              <View class="gap-1.5 rounded-lg border border-border bg-muted/30 p-2">
                <Text class="text-[11px] font-medium text-foreground">打开程序（双击 / 右键「打开」文件时）</Text>
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[10px] text-muted-foreground">用谁打开</Text>
                  <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                    <Tab active={openWith() === "winc"} label="winc" onPress={() => openWith.set("winc")} />
                    <Tab active={openWith() === "default"} label="系统默认程序" onPress={() => openWith.set("default")} />
                  </View>
                  <View class="flex-1" />
                  <Text class="text-[11px] text-muted-foreground">文件夹默认用资源管理器，右键「打开方式」可用 winc 打开</Text>
                </View>
                {openWith() === "winc" ? (
                  <View class="gap-2">
                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-[10px] text-muted-foreground">窗口</Text>
                      <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                        <Tab active={wincFresh()} label="每次新窗口" onPress={() => wincFresh.set(true)} />
                        <Tab active={!wincFresh()} label="沿用已有窗口" onPress={() => wincFresh.set(false)} />
                      </View>
                      <View class="flex-1" />
                    </View>
                    <Text class="text-[10px] leading-relaxed text-muted-foreground">
                      {wincFresh()
                        ? "每次打开都新起一个 winc 进程（-n），并关闭 winc 的「启动时恢复上次标签」，窗口里只有刚打开的这个文件"
                        : "把文件作为新标签交给已在运行的 winc 窗口（winc 自己的配置不改动）"}
                    </Text>
                    <Field label="winc.exe 路径" hint="留空自动探测 PATH / %LOCALAPPDATA%\\Programs\\winc">
                      <Input class={INPUT} value={wincPath()} onChange={(e) => wincPath.set(e.value)} placeholder="C:\\Users\\...\\winc.exe" />
                    </Field>
                    <StatusLine
                      ok={!!tools()?.winc.available}
                      text={
                        tools()?.winc.available
                          ? `✓ ${shortPath(tools()!.winc.path, 52)}`
                          : "✗ 未找到 winc.exe"
                      }
                    />
                  </View>
                ) : null}
              </View>

              <View class="gap-1.5 rounded-lg border border-border bg-muted/30 p-2">
                <Text class="text-[11px] font-medium text-foreground">FolderZipReplacer（右键 .zip → 发送到 FolderZipReplacer）</Text>
                <Text class="text-[10px] leading-relaxed text-muted-foreground">
                  把选中的压缩包直接传入 FolderZipReplacer 的「替换压缩包」区（待发送 zip），再选择本机或局域网远端目标文件夹执行替换。
                </Text>
                <Field label="FolderZipReplacer.exe 路径" hint="留空自动探测 PATH / %USERPROFILE%\\Documents\\dev\\FolderZipReplacer">
                  <Input
                    class={INPUT}
                    value={folderZipReplacerPath()}
                    onChange={(e) => folderZipReplacerPath.set(e.value)}
                    placeholder="C:\\...\\FolderZipReplacer.exe"
                  />
                </Field>
                <StatusLine
                  ok={!!tools()?.folderZipReplacer.available}
                  text={
                    tools()?.folderZipReplacer.available
                      ? `✓ ${shortPath(tools()!.folderZipReplacer.path, 52)}`
                      : "✗ 未找到 FolderZipReplacer.exe"
                  }
                />
              </View>

              <Field label="跳过的目录" hint="每行一个，传给 fd -E 与 rg -g '!**/目录/**'">
                <Input class={AREA} multiline value={excludes()} onChange={(e) => excludes.set(e.value)} />
              </Field>

              <View class="flex-row gap-2">
                <View class="flex-1">
                  <Field label="文本搜索文件大小上限（MB）" hint="rg --max-filesize">
                    <Input class={INPUT} value={maxSize()} onChange={(e) => maxSize.set(e.value)} />
                  </Field>
                </View>
                <View class="flex-1">
                  <Field label="结果上限" hint="超出即截断">
                    <Input class={INPUT} value={maxResults()} onChange={(e) => maxResults.set(e.value)} />
                  </Field>
                </View>
                <View class="flex-1">
                  <Field label="每文件匹配行上限" hint="rg --max-count">
                    <Input class={INPUT} value={maxMatches()} onChange={(e) => maxMatches.set(e.value)} />
                  </Field>
                </View>
              </View>

              <SwitchRow
                label="遵守 .gitignore 等忽略文件"
                hint="关闭时用 --no-ignore，结果更可预期"
                value={respectIgnore}
                onChange={(v) => respectIgnore.set(v)}
              />
              <SwitchRow
                label="跟随符号链接 / junction"
                hint="可能造成重复遍历，默认关闭"
                value={followLinks}
                onChange={(v) => followLinks.set(v)}
              />
            </View>
          ) : null}

          {tab() === "terminal" ? (
            <View class="gap-2 pr-1">
              <View class="gap-1.5 rounded-lg border border-border bg-muted/30 p-2">
                <Text class="text-[11px] font-medium text-foreground">内置终端使用的 Shell</Text>
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[10px] text-muted-foreground">启动方式</Text>
                  <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                    <Tab testID="settings-shell-auto" active={terminalShell() === "auto"} label="自动" onPress={() => terminalShell.set("auto")} />
                    <Tab testID="settings-shell-pwsh7" active={terminalShell() === "pwsh7"} label="PowerShell 7" onPress={() => terminalShell.set("pwsh7")} />
                    <Tab testID="settings-shell-ps" active={terminalShell() === "powershell"} label="PowerShell" onPress={() => terminalShell.set("powershell")} />
                    <Tab testID="settings-shell-cmd" active={terminalShell() === "cmd"} label="cmd" onPress={() => terminalShell.set("cmd")} />
                    <Tab testID="settings-shell-custom" active={terminalShell() === "custom"} label="自定义" onPress={() => terminalShell.set("custom")} />
                  </View>
                </View>
                <Text class="text-[10px] leading-relaxed text-muted-foreground">
                  {terminalShell() === "auto"
                    ? "自动：优先使用本机最新版的 PowerShell 7（pwsh.exe），找不到再退回 Windows PowerShell，最后用 cmd。"
                    : terminalShell() === "pwsh7"
                      ? "固定 PowerShell 7：本机找不到时会按 PowerShell 7 → Windows PowerShell → cmd 的顺序回退。"
                      : terminalShell() === "powershell"
                        ? "优先使用本机最新版 PowerShell 7，找不到时回退到 Windows PowerShell 与 cmd。"
                        : terminalShell() === "cmd"
                          ? "固定使用 cmd.exe，不启动 PowerShell。"
                          : "自己指定可执行文件的完整路径；路径无效时按默认顺序回退。"}
                </Text>
              </View>

              {terminalShell() === "custom" ? (
                <Field
                  label="可执行文件完整路径"
                  hint="例如 C:\\Program Files\\PowerShell\\7\\pwsh.exe；文件不存在时自动回退"
                >
                  <Input
                    class={INPUT}
                    value={terminalShellPath()}
                    onChange={(e) => terminalShellPath.set(e.value)}
                    placeholder="C:\\tools\\shell.exe"
                  />
                </Field>
              ) : null}

              <View class="gap-1.5 rounded-lg border border-border bg-muted/30 p-2">
                <Text class="text-[11px] font-medium text-foreground">探测结果</Text>
                <StatusLine
                  ok={!!tools()?.pwsh7.available}
                  text={
                    tools()?.pwsh7.available
                      ? `PowerShell ${tools()!.pwsh7.version} — ${shortPath(tools()!.pwsh7.path, 40)}`
                      : tools()?.pwsh7.note ?? "正在检测…"
                  }
                />
                <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
                  <Text class="shrink-0 text-[10px] text-muted-foreground">当前选用</Text>
                  <Text class="shrink-0 text-[11px] font-medium text-foreground">
                    {tools()?.shell.name ?? "—"}
                  </Text>
                  <Text
                    tooltip={tip(tools()?.shell.path ?? "")}
                    class="text-[10px] text-muted-foreground truncate"
                  >
                    {shortPath(tools()?.shell.path ?? "", 40)}
                  </Text>
                </View>
                <Text class="text-[10px] leading-relaxed text-muted-foreground">
                  {tools()?.shell.note ?? ""}
                </Text>
                <Text class="text-[10px] leading-relaxed text-muted-foreground">
                  改完保存后，已打开的终端标签需点「重启」才会用新的 shell。
                </Text>
              </View>
            </View>
          ) : null}

          {tab() === "admin" ? (
            <View class="gap-2 pr-1">
              <Field
                label="允许「管理员打开」的后缀白名单"
                hint="只有这些后缀才会提权启动；其它类型（.txt / .log …）会被直接拦截并提示"
              >
                <Input class={AREA} multiline value={adminExts()} onChange={(e) => adminExts.set(e.value)} />
              </Field>
              <View class="gap-1.5 rounded-lg border border-border bg-muted/30 p-2">
                <Text class="text-[12px] font-medium text-foreground">实现说明</Text>
                <Text class="text-[10px] leading-relaxed text-muted-foreground">
                  提权通过 `Start-Process -Verb RunAs` 完成，脚本用 -EncodedCommand 传入以避免多层引号；
                  提权进程的工作目录不可靠，脚本里已先 Set-Location 到目标目录。
                  另外：本工具自身以管理员身份运行时，会因 UIPI 收不到普通权限资源管理器的拖放。
                </Text>
              </View>
            </View>
          ) : null}

          {tab() === "menus" ? (
            <View class="gap-2 pr-1">
              <View class="flex-row items-center gap-2">
                <Text class="text-[10px] text-muted-foreground">
                  占位符：{"{file} {file_q} {dir} {dir_q} {name} {ext} {group} {folder} {line}"}
                </Text>
                <View class="flex-1" />
                <View class="rounded px-1.5 py-0.5 hover:bg-primary/10 active:bg-primary/15" onPress={addMenu}>
                  <Text class="text-[10px] font-medium text-primary">+ 新增菜单项</Text>
                </View>
              </View>

              <Each of={menus()}>
                {(m) => (
                  <View class="gap-1.5 rounded-lg border border-border bg-background p-2">
                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-[11px] font-medium text-foreground">{m().label}</Text>
                      <View class="rounded bg-muted px-1 py-px">
                        <Text class="text-[9px] text-muted-foreground">{m().target}</Text>
                      </View>
                      <View class="rounded bg-muted px-1 py-px">
                        <Text class="text-[9px] text-muted-foreground">{m().mode}</Text>
                      </View>
                      <View class="flex-1" />
                      <View
                        class={cls(
                          "rounded px-1.5 py-0.5",
                          m().enabled ? "bg-success/10 hover:bg-success/15" : "hover:bg-accent",
                        )}
                        onPress={() => patchMenu(m().id, { enabled: !m().enabled })}
                      >
                        <Text
                          class={cls(
                            "text-[10px] font-medium",
                            m().enabled ? "text-success" : "text-muted-foreground",
                          )}
                        >
                          {m().enabled ? "已启用" : "已停用"}
                        </Text>
                      </View>
                      <View
                        class="rounded px-1.5 py-0.5 hover:bg-accent"
                        onPress={() => editing.set(editing() === m().id ? null : m().id)}
                      >
                        <Text class="text-[10px] font-medium text-foreground">
                          {editing() === m().id ? "收起" : "编辑"}
                        </Text>
                      </View>
                      <View class="rounded px-1.5 py-0.5 hover:bg-destructive/10" onPress={() => removeMenu(m().id)}>
                        <Text class="text-[10px] font-medium text-destructive">删除</Text>
                      </View>
                    </View>

                    {editing() === m().id ? (
                      <View class="gap-1.5">
                        <View class="flex-row gap-1.5">
                          <View class="flex-1">
                            <Field label="名称">
                              <Input
                                class={INPUT}
                                value={m().label}
                                onChange={(e) => patchMenu(m().id, { label: e.value })}
                              />
                            </Field>
                          </View>
                          <View class="flex-1">
                            <Field label="生效后缀（空=不限）">
                              <Input
                                class={INPUT}
                                value={m().extensions.join(", ")}
                                onChange={(e) => patchMenu(m().id, { extensions: lines(e.value) })}
                              />
                            </Field>
                          </View>
                        </View>
                        <View class="flex-row items-center gap-2">
                          <Text class="text-[11px] text-muted-foreground">适用对象</Text>
                          <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                            <Tab active={m().target === "file"} label="文件" onPress={() => patchMenu(m().id, { target: "file" })} />
                            <Tab active={m().target === "folder"} label="文件夹" onPress={() => patchMenu(m().id, { target: "folder" })} />
                            <Tab active={m().target === "group"} label="分组" onPress={() => patchMenu(m().id, { target: "group" })} />
                          </View>
                          <View class="flex-1" />
                          <Text class="text-[11px] text-muted-foreground">执行方式</Text>
                          <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                            <Tab active={m().mode === "powershell"} label="PowerShell" onPress={() => patchMenu(m().id, { mode: "powershell" })} />
                            <Tab active={m().mode === "elevated"} label="提权" onPress={() => patchMenu(m().id, { mode: "elevated" })} />
                            <Tab active={m().mode === "shell"} label="cmd" onPress={() => patchMenu(m().id, { mode: "shell" })} />
                          </View>
                        </View>
                        <Field label="命令模板">
                          <Input
                            class={AREA}
                            multiline
                            value={m().template}
                            onChange={(e) => patchMenu(m().id, { template: e.value })}
                          />
                        </Field>
                      </View>
                    ) : (
                      <Text class="font-mono text-[10px] text-muted-foreground truncate">{m().template}</Text>
                    )}
                  </View>
                )}
              </Each>
            </View>
          ) : null}

          {tab() === "agents" ? (
            <View class="gap-2 pr-1">
              <View class="flex-row items-center gap-2">
                <Text class="text-[10px] text-muted-foreground">
                  全局识别本机桌面 Agent（WorkBuddy / WorkBuddy AI / Paseo / T3 Code / Orca）与 PATH、npm / pnpm / bun / scoop / cargo / winget / Python Scripts 等位置的命令行 Agent；npm 类 Agent 会按 engines.node 自动选用兼容的 Node 版本（mise / fnm / nvm / Volta / 系统安装，仅对本次启动生效）；也可添加任意自定义 Agent。
                </Text>
                <View class="flex-1" />
                <View
                  testID="settings-refresh-agents"
                  class="rounded px-1.5 py-0.5 hover:bg-primary/10 active:bg-primary/15"
                  onPress={() => void refreshAgents()}
                >
                  <Text class="text-[10px] font-medium text-primary">重新检测</Text>
                </View>
              </View>

              <View class="gap-1 rounded-lg border border-border bg-muted/30 p-2">
                <Text class="text-[11px] font-medium text-foreground">本机识别结果</Text>
                <Each of={agents()}>
                  {(a) => (
                    <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
                      <View
                        class={cls(
                          "size-1.5 shrink-0 rounded-full",
                          a().installed ? "bg-success" : "bg-muted-foreground/40",
                        )}
                      />
                      <Text class="w-[124px] shrink-0 text-[11px] text-foreground truncate">
                        {a().name}
                      </Text>
                      <View class="shrink-0 rounded bg-muted px-1 py-px">
                        <Text class="text-[9px] text-muted-foreground">{a().kind}</Text>
                      </View>
                      <Text
                        tooltip={tip(a().detail)}
                        class={cls(
                          "flex-1 text-[10px] truncate",
                          a().installed ? "text-muted-foreground" : "text-muted-foreground/70",
                        )}
                      >
                        {a().detail}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>

              <View class="flex-row items-center gap-2">
                <Text class="text-[10px] text-muted-foreground">
                  自定义 Agent：cli 在底部终端运行命令（占位符 {"{paths} {prompt} {cwd}"}）；app 直接启动桌面应用；url 用模板唤起（{"{blocks} {cwd} {paths} {path}"}）。
                </Text>
                <View class="flex-1" />
                <View
                  testID="settings-add-agent"
                  class="rounded px-1.5 py-0.5 hover:bg-primary/10 active:bg-primary/15"
                  onPress={addAgent}
                >
                  <Text class="text-[10px] font-medium text-primary">+ 新增 Agent</Text>
                </View>
              </View>

              {customAgents().length === 0 ? (
                <Text class="text-[10px] text-muted-foreground">
                  还没有自定义 Agent。点击「+ 新增 Agent」可接入任意命令行 Agent 或 URL 协议。
                </Text>
              ) : null}

              <Each of={customAgents()}>
                {(c) => (
                  <View class="gap-1.5 rounded-lg border border-border bg-background p-2">
                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-[11px] font-medium text-foreground">{c().name || "新 Agent"}</Text>
                      <View class="rounded bg-muted px-1 py-px">
                        <Text class="text-[9px] text-muted-foreground">{c().kind}</Text>
                      </View>
                      <View class="flex-1" />
                      <View
                        class={cls(
                          "rounded px-1.5 py-0.5",
                          c().enabled ? "bg-success/10 hover:bg-success/15" : "hover:bg-accent",
                        )}
                        onPress={() => patchAgent(c().id, { enabled: !c().enabled })}
                      >
                        <Text
                          class={cls(
                            "text-[10px] font-medium",
                            c().enabled ? "text-success" : "text-muted-foreground",
                          )}
                        >
                          {c().enabled ? "已启用" : "已停用"}
                        </Text>
                      </View>
                      <View
                        testID={`agent-delete-${c().id}`}
                        class="rounded px-1.5 py-0.5 hover:bg-destructive/10"
                        onPress={() => removeAgent(c().id)}
                      >
                        <Text class="text-[10px] font-medium text-destructive">删除</Text>
                      </View>
                    </View>
                    <View class="flex-row gap-1.5">
                      <View class="flex-1">
                        <Field label="名称">
                          <Input
                            class={INPUT}
                            value={c().name}
                            onChange={(e) => patchAgent(c().id, { name: e.value })}
                          />
                        </Field>
                      </View>
                      <View class="flex-1">
                        <Field label="调用方式">
                          <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                            <Tab
                              active={c().kind === "cli"}
                              label="命令行 cli"
                              onPress={() => patchAgent(c().id, { kind: "cli" })}
                            />
                            <Tab
                              active={c().kind === "app"}
                              label="桌面应用 app"
                              onPress={() => patchAgent(c().id, { kind: "app" })}
                            />
                            <Tab
                              active={c().kind === "url"}
                              label="URL 模板"
                              onPress={() => patchAgent(c().id, { kind: "url" })}
                            />
                          </View>
                        </Field>
                      </View>
                    </View>
                    <Field
                      label={
                        c().kind === "url"
                          ? "URL 模板"
                          : c().kind === "app"
                            ? "程序（可执行文件名或完整路径）"
                            : "命令（可执行文件名或完整路径）"
                      }
                      hint={
                        c().kind === "url"
                          ? "支持占位符 {blocks}（选中项内容块 JSON，已 URL 编码）、{cwd}、{paths}、{path}"
                          : "留空或只写命令名时会在全局 PATH / npm 等目录中查找；也可填绝对路径"
                      }
                    >
                      <Input
                        class={INPUT}
                        value={c().command}
                        onChange={(e) => patchAgent(c().id, { command: e.value })}
                        placeholder={
                          c().kind === "url"
                            ? "myagent://task?blocks={blocks}&cwd={cwd}"
                            : c().kind === "app"
                              ? "Paseo.exe"
                              : "claude"
                        }
                      />
                    </Field>
                    {c().kind === "url" ? null : (
                      <Field
                        label="参数模板"
                        hint="支持 {paths}（展开为多个路径参数）、{prompt}（单条初始提示）、{cwd}；留空表示不带参数启动"
                      >
                        <Input
                          class={INPUT}
                          value={c().args}
                          onChange={(e) => patchAgent(c().id, { args: e.value })}
                          placeholder="{prompt}"
                        />
                      </Field>
                    )}
                  </View>
                )}
              </Each>
            </View>
          ) : null}
        </Scroll>

        <View class="flex-row items-center gap-2 border-t border-border pt-2">
          <Text class="text-[10px] text-muted-foreground">
            配置保存在 %LOCALAPPDATA%\Valise\config.json
          </Text>
          <View class="flex-1" />
          <Button class={BTN_OUTLINE} onPress={() => promptForUpdate()}>
            <Text class="text-[12px] font-medium text-foreground">检查更新</Text>
          </Button>
          <Button class={BTN_OUTLINE} onPress={close}>
            <Text class="text-[12px] font-medium text-foreground">取消</Text>
          </Button>
          {tab() === "menus" ? (
            <Button class={BTN_PRIMARY} onPress={saveAllMenus}>
              <Text class="text-[12px] font-medium text-primary-foreground">保存菜单</Text>
            </Button>
          ) : tab() === "agents" ? (
            <Button testID="settings-save-agents" class={BTN_PRIMARY} onPress={saveAllAgents}>
              <Text class="text-[12px] font-medium text-primary-foreground">保存 Agent</Text>
            </Button>
          ) : (
            <Button class={BTN_PRIMARY} onPress={save}>
              <Text class="text-[12px] font-medium text-primary-foreground">保存设置</Text>
            </Button>
          )}
        </View>
      </View>
    </Dialog>
  );
}
