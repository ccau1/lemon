import { spawn, spawnSync } from "child_process";
import fs from "fs";
import path from "path";

const isMac = process.platform === "darwin";

export interface IdeInfo {
  id: string;
  name: string;
}

interface IdeDef {
  id: string;
  name: string;
  commands: string[];
  macApp?: string;
}

const IDES: IdeDef[] = [
  { id: "vscode", name: "VS Code", commands: ["code"], macApp: "Visual Studio Code" },
  { id: "cursor", name: "Cursor", commands: ["cursor"], macApp: "Cursor" },
  { id: "zed", name: "Zed", commands: ["zed"], macApp: "Zed" },
  { id: "vscode-insiders", name: "VS Code Insiders", commands: ["code-insiders"], macApp: "Visual Studio Code - Insiders" },
  { id: "intellij", name: "IntelliJ IDEA", commands: ["idea"], macApp: "IntelliJ IDEA" },
  { id: "webstorm", name: "WebStorm", commands: ["webstorm"], macApp: "WebStorm" },
  { id: "goland", name: "GoLand", commands: ["goland"], macApp: "GoLand" },
  { id: "pycharm", name: "PyCharm", commands: ["pycharm"], macApp: "PyCharm" },
  { id: "rider", name: "Rider", commands: ["rider"], macApp: "Rider" },
  { id: "fleet", name: "Fleet", commands: ["fleet"], macApp: "Fleet" },
  { id: "sublime", name: "Sublime Text", commands: ["subl"], macApp: "Sublime Text" },
  { id: "xcode", name: "Xcode", commands: [], macApp: "Xcode" },
];

const JETBRAINS_IDS = ["intellij", "webstorm", "goland", "pycharm", "rider"];

function hasCommand(cmd: string): boolean {
  return spawnSync("which", [cmd], { stdio: "ignore" }).status === 0;
}

function hasMacApp(app: string): boolean {
  return (
    fs.existsSync(`/Applications/${app}.app`) ||
    fs.existsSync(path.join(process.env.HOME || "", "Applications", `${app}.app`))
  );
}

function isInstalled(ide: IdeDef): boolean {
  return ide.commands.some(hasCommand) || (isMac && !!ide.macApp && hasMacApp(ide.macApp));
}

export function detectInstalledIdes(): IdeInfo[] {
  return IDES.filter(isInstalled).map(({ id, name }) => ({ id, name }));
}

function byId(id: string): IdeDef | undefined {
  return IDES.find((d) => d.id === id);
}

// Infer the IDE from markers the repo itself carries.
function detectFromRepo(repoPath: string): string | undefined {
  let entries: string[];
  try {
    entries = fs.readdirSync(repoPath);
  } catch {
    return undefined;
  }
  if (entries.includes(".idea")) {
    const jb = JETBRAINS_IDS.map(byId).find((d): d is IdeDef => !!d && isInstalled(d));
    if (jb) return jb.id;
  }
  if (entries.includes(".vscode") && isInstalled(IDES[0])) return "vscode";
  if (entries.includes(".zed")) {
    const zed = byId("zed");
    if (zed && isInstalled(zed)) return "zed";
  }
  if (entries.includes(".fleet")) {
    const fleet = byId("fleet");
    if (fleet && isInstalled(fleet)) return "fleet";
  }
  if (entries.some((e) => e.endsWith(".xcworkspace") || e.endsWith(".xcodeproj"))) {
    const xcode = byId("xcode");
    if (xcode && isInstalled(xcode)) return "xcode";
  }
  return undefined;
}

// Resolution order: explicit config (workspace > global, merged by ConfigManager)
// > repo markers > first installed IDE. A configured value matching a known id
// uses that definition; anything else is treated as a raw CLI command.
export function resolveIde(repoPath: string, configured?: string): IdeDef | undefined {
  if (configured && configured !== "auto") {
    return byId(configured) ?? { id: configured, name: configured, commands: [configured] };
  }
  const markerId = detectFromRepo(repoPath);
  if (markerId) return byId(markerId);
  return IDES.find(isInstalled);
}

export function openInIde(repoPath: string, ide: IdeDef): void {
  const cmd = ide.commands.find(hasCommand);
  if (cmd) {
    spawn(cmd, [repoPath], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (isMac && ide.macApp && hasMacApp(ide.macApp)) {
    spawn("open", ["-a", ide.macApp, repoPath], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  throw new Error(`${ide.name} is not installed on this machine`);
}
