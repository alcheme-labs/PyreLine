export type DesktopLocale = "zh" | "en";

export type DesktopMessages = {
  chooseTitle: string;
  chooseMessage: string;
  useFolder: string;
  switchWorkspace: string;
  quit: string;
  edit: string;
  undo: string;
  redo: string;
  cut: string;
  copy: string;
  paste: string;
  selectAll: string;
  startupFailed: string;
  fileUnavailable: string;
};

const messages: Record<DesktopLocale, DesktopMessages> = {
  zh: {
    chooseTitle: "选择 PYRELINE 工作区",
    chooseMessage: "Agent 只会在这个文件夹中读取和修改文件。",
    useFolder: "使用此文件夹",
    switchWorkspace: "切换工作区…",
    quit: "退出 PYRELINE",
    edit: "编辑",
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "复制",
    paste: "粘贴",
    selectAll: "全选",
    startupFailed: "PYRELINE 启动失败",
    fileUnavailable: "文件不存在或不在当前工作区内",
  },
  en: {
    chooseTitle: "Choose a PYRELINE workspace",
    chooseMessage: "The Agent will only read and modify files in this folder.",
    useFolder: "Use this folder",
    switchWorkspace: "Switch workspace…",
    quit: "Quit PYRELINE",
    edit: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    startupFailed: "PYRELINE failed to start",
    fileUnavailable: "The file does not exist or is outside the current workspace",
  },
};

export function desktopMessages(locale: DesktopLocale): DesktopMessages {
  return messages[locale];
}
