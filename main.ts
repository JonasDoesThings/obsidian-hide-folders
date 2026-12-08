import {App, Plugin, PluginSettingTab, TAbstractFile, TFolder, setIcon, Setting, type SettingDefinitionItem} from "obsidian";
import {CompatQuickExplorer} from "./compat/compat-quickexplorer";
import {CompatLayerController} from "./compat/compatlayer";
import {
  clearHiddenSelection,
  ExplorerItemFilter,
  FileExplorerView,
  filterFileExplorer,
  isFilterableFileExplorer,
  isHidden,
  refreshFileExplorer,
} from "./file-explorer";

export interface HideFoldersPluginSettings {
  areFoldersHidden: boolean;
  matchCaseInsensitive: boolean;
  addHiddenFoldersToObsidianIgnoreList: boolean;
  hideBottomStatusBarIndicatorText: boolean;
  enableCompatQuickExplorer: boolean;
  attachmentFolderNames: string[];
}

const DEFAULT_SETTINGS: HideFoldersPluginSettings = {
  areFoldersHidden: true,
  matchCaseInsensitive: true,
  addHiddenFoldersToObsidianIgnoreList: false,
  hideBottomStatusBarIndicatorText: false,
  enableCompatQuickExplorer: false,
  attachmentFolderNames: ["attachments"],
};

export default class HideFoldersPlugin extends Plugin {
  settings!: HideFoldersPluginSettings;
  ribbonIconButton!: HTMLElement;
  statusBarItem?: HTMLElement;
  private readonly quickExplorer = new CompatLayerController(CompatQuickExplorer, () => this.settings);
  private unloaded = false;
  private warnedUnsupportedExplorer = false;
  private readonly fileExplorerFilters = new Map<FileExplorerView, () => void>();
  private explorerItemFilter?: ExplorerItemFilter;

  private syncFileExplorers(refresh = false) {
    if (this.unloaded) return;
    const views: FileExplorerView[] = [];
    for (const leaf of this.app.workspace.getLeavesOfType("file-explorer")) {
      if (leaf.isDeferred) continue;
      if (!isFilterableFileExplorer(leaf.view)) {
        if (!this.warnedUnsupportedExplorer) {
          this.warnedUnsupportedExplorer = true;
          console.error("[obsidian-hide-folders] failed to hook file explorer. the API surface probably changed in an update. please report to https://github.com/JonasDoesThings/obsidian-hide-folders/issues");
        }
        continue;
      }
      views.push(leaf.view);
    }

    for (const [view, unfilter] of this.fileExplorerFilters) {
      if (views.includes(view)) continue;
      unfilter();
      this.fileExplorerFilters.delete(view);
    }

    for (const view of views) {
      if (!this.fileExplorerFilters.has(view)) {
        this.fileExplorerFilters.set(view, filterFileExplorer(view, () => this.explorerItemFilter));
      } else if (refresh) {
        refreshFileExplorer(view, this.explorerItemFilter);
      }
    }
  }

  async toggleFunctionality() {
    this.settings.areFoldersHidden = !this.settings.areFoldersHidden;
    this.ribbonIconButton.ariaLabel = this.settings.areFoldersHidden ? "Show hidden folders" : "Hide hidden folders again";
    setIcon(this.ribbonIconButton, this.settings.areFoldersHidden ? "eye" : "eye-off");
    if(this.statusBarItem) {
      this.statusBarItem.setText(this.settings.areFoldersHidden ? "Configured folders are hidden" : "");
    }
    await this.saveSettings();
    await this.updateObsidianIgnoreList();
  }

  createIgnoreListRegExpForFolderName(rawFolderName: string) {
    const folderName = this.settings.matchCaseInsensitive
      ? getFolderNameWithoutPrefix(rawFolderName).split("").map(c => c.toLowerCase() != c.toUpperCase() ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c).join("")
      : getFolderNameWithoutPrefix(rawFolderName);

    if(rawFolderName.toLowerCase().startsWith("endswith::")) {
      return `/(${folderName}$)|(${folderName}/)/`;
    } else if(rawFolderName.toLowerCase().startsWith("startswith::")) {
      return `/(^${folderName})|(/${folderName})/`;
    } else {
      return `/${folderName}/`;
    }
  }

  async updateObsidianIgnoreList(processFeatureDisabling?: boolean) {
    if(!this.settings.addHiddenFoldersToObsidianIgnoreList && !processFeatureDisabling) return;
    if(!("getConfig" in this.app.vault && "setConfig" in this.app.vault)) {
      console.error("[obsidian-hide-folders] failed to update obsidian ignore list. the API surface probably changed in an update. please report to https://github.com/JonasDoesThings/obsidian-hide-folders/issues");
      return;
    }

    // @ts-ignore
    let ignoreList = (this.app.vault.getConfig("userIgnoreFilters") ?? []) as string[];

    if (this.settings.areFoldersHidden && !processFeatureDisabling) {
      this.settings.attachmentFolderNames.forEach(folderName => {
        if(getFolderNameWithoutPrefix(folderName).trim() === "") return;
        if(ignoreList.contains(this.createIgnoreListRegExpForFolderName(folderName))) return;
        ignoreList.push(this.createIgnoreListRegExpForFolderName(folderName));
      });
    } else {
      const folderNameRegexes = this.settings.attachmentFolderNames.map(folderName => this.createIgnoreListRegExpForFolderName(folderName));
      ignoreList = ignoreList.filter((s) => !folderNameRegexes.includes(s));
    }

    // @ts-ignore
    this.app.vault.setConfig("userIgnoreFilters", ignoreList);
  }

  async removeSpecificFoldersFromObsidianIgnoreList(folderNames: string[]) {
    if(!("config" in this.app.vault)) {
      console.error("[obsidian-hide-folders] failed to remove from obsidian ignore list. the API surface probably changed in an update. please report to https://github.com/JonasDoesThings/obsidian-hide-folders/issues");
      return;
    }

    folderNames.forEach(folderName => {
      (this.app.vault as {config?: {userIgnoreFilters?: string[]}}).config?.userIgnoreFilters?.remove(this.createIgnoreListRegExpForFolderName(folderName));
    });
    this.app.vault.trigger("config-changed");
  }

  createBottomStatusBarIndicatorTextItem() {
    if(this.statusBarItem) return; // prevent multiple instantiations

    // This adds a status bar item to the bottom of the app.
    this.statusBarItem = this.addStatusBarItem();
    this.statusBarItem.setText(this.settings.areFoldersHidden ? "Configured folders are hidden" : "");
  }

  async onload() {
    await this.loadSettings();
    this.compileFolderMatchers();

    // This creates an icon in the left ribbon.
    this.ribbonIconButton = this.addRibbonIcon(this.settings.areFoldersHidden ? "eye" : "eye-off", this.settings.areFoldersHidden ? "Show hidden folders" : "Hide hidden folders again", () => {
      void this.toggleFunctionality();
    });

    if(!this.settings.hideBottomStatusBarIndicatorText) {
      this.createBottomStatusBarIndicatorTextItem();
    }

    // This adds a simple command that can be triggered anywhere
    this.addCommand({
      id: "toggle-attachment-folders",
      name: "Toggle visibility of hidden folders",
      callback: () => {
        void this.toggleFunctionality();
      },
    });

    // This adds a settings tab so the user can configure various aspects of the plugin
    this.addSettingTab(new HideFoldersPluginSettingTab(this.app, this));

    this.registerEvent(this.app.vault.on("rename", file => {
      // Obsidian re-sorts the explorer by itself after create/rename (verified via debug
      // logging), so visibility needs no refresh here. We only drop a just-hidden item from
      // the selection/focus so keyboard actions like Delete can't hit an invisible item.
      if (this.explorerItemFilter && isHidden(file, this.explorerItemFilter)) {
        for (const view of this.fileExplorerFilters.keys()) {
          clearHiddenSelection(view, this.explorerItemFilter);
        }
      }
      this.quickExplorer.refresh();
    }));

    this.registerEvent(this.app.workspace.on("layout-change", () => this.syncFileExplorers()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
      if (leaf?.getViewState().type !== "file-explorer") return;
      void leaf.loadIfDeferred().then(() => this.syncFileExplorers());
    }));
    this.app.workspace.onLayoutReady(() => {
      this.syncFileExplorers();
      this.quickExplorer.sync();
    });
  }

  onunload() {
    this.unloaded = true;
    this.quickExplorer.destroy();
    for (const [view, unfilter] of this.fileExplorerFilters) {
      unfilter();
      refreshFileExplorer(view);
    }
    this.fileExplorerFilters.clear();
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<HideFoldersPluginSettings>);
  }

  async saveSettings() {
    this.compileFolderMatchers();
    this.syncFileExplorers(true);
    this.quickExplorer.sync();
    await this.saveData(this.settings);
  }

  private compileFolderMatchers() {
    this.explorerItemFilter = undefined;
    if (!this.settings.areFoldersHidden) return;

    const normalize = this.settings.matchCaseInsensitive
      ? (value: string) => value.toLowerCase()
      : (value: string) => value;
    const matchers: Array<(path: string, file: TAbstractFile) => boolean> = [];
    for (const folderName of this.settings.attachmentFolderNames) {
      const pattern = getFolderNameWithoutPrefix(folderName).trim();
      if (pattern === "") continue;

      const value = normalize(pattern);
      const pathSegment = "/" + value;
      const rule = folderName.toLowerCase();
      // Preserve prior selector semantics: startsWith:: matches folders only,
      // while endsWith:: and exact rules match both folders and files.
      if (rule.startsWith("startswith::")) {
        matchers.push((path, file) => file instanceof TFolder && (path.startsWith(value) || path.includes(pathSegment)));
      } else if (rule.startsWith("endswith::")) {
        matchers.push(path => path.endsWith(value));
      } else {
        matchers.push(path => path === value || path.endsWith(pathSegment));
      }
    }
    if (matchers.length > 0) {
      this.explorerItemFilter = file => {
        const path = normalize(file.path);
        return matchers.some(matches => matches(path, file));
      };
    }
  }
}

class HideFoldersPluginSettingTab extends PluginSettingTab {
  plugin: HideFoldersPlugin;

  constructor(app: App, plugin: HideFoldersPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  override getSettingDefinitions() {
    return [
      {
        name: "Folders to hide",
        desc: "Enter one exact folder name or rule per line. Use startsWith::prefix or endsWith::suffix for partial matches.",
        render: (setting) => {
          setting.addTextArea(text => text
            .setPlaceholder("One folder name or rule per line")
            .setValue(this.plugin.settings.attachmentFolderNames.join("\n"))
            .onChange(async (value) => {
              const folderNames = value.split("\n");
              const removedFolders = this.plugin.settings.attachmentFolderNames.filter(name => !folderNames.includes(name));
              await this.plugin.removeSpecificFoldersFromObsidianIgnoreList(removedFolders);
              this.plugin.settings.attachmentFolderNames = folderNames;
              await this.plugin.saveSettings();
              await this.plugin.updateObsidianIgnoreList();
            }));
        },
      },
      {
        name: "Ignore case",
        desc: "Treat uppercase and lowercase letters as equivalent when matching folder names.",
        render: (setting) => {
          setting.addToggle(toggle => toggle
            .setValue(this.plugin.settings.matchCaseInsensitive)
            .onChange(async (value) => {
              // Remove exclusions built with the previous case matching mode.
              await this.plugin.removeSpecificFoldersFromObsidianIgnoreList(this.plugin.settings.attachmentFolderNames);
              this.plugin.settings.matchCaseInsensitive = value;
              await this.plugin.saveSettings();
              await this.plugin.updateObsidianIgnoreList();
            }));
        },
      },
      {
        name: "Hide folders",
        desc: "Hide folders that match the configured rules.",
        render: (setting) => {
          setting.addToggle(toggle => toggle
            .setValue(this.plugin.settings.areFoldersHidden)
            .onChange(async (value) => {
              this.plugin.settings.areFoldersHidden = value;
              await this.plugin.saveSettings();
              await this.plugin.updateObsidianIgnoreList();
            }));
        },
      },
      {
        name: "Add hidden folders to excluded files",
        desc: "Hide matching files from search, graph view, and unlinked mentions. Make them less prominent in the quick switcher and link suggestions.",
        render: (setting) => {
          setting.addToggle(toggle => toggle
            .setValue(this.plugin.settings.addHiddenFoldersToObsidianIgnoreList)
            .onChange(async (value) => {
              this.plugin.settings.addHiddenFoldersToObsidianIgnoreList = value;
              await this.plugin.saveSettings();
              await this.plugin.updateObsidianIgnoreList(!value);
            }));
        },
      },
      {
        name: "Hide status bar indicator",
        desc: "Remove the status bar message shown while the configured folders are hidden.",
        render: (setting) => {
          setting.addToggle(toggle => toggle
            .setValue(this.plugin.settings.hideBottomStatusBarIndicatorText)
            .onChange(async (value) => {
              this.plugin.settings.hideBottomStatusBarIndicatorText = value;
              if (value) {
                this.plugin.statusBarItem?.remove();
                this.plugin.statusBarItem = undefined;
              } else {
                this.plugin.createBottomStatusBarIndicatorTextItem();
              }
              await this.plugin.saveSettings();
            }));
        },
      },
      {
        name: "GitHub",
        desc: "Report issues, share ideas, browse the source code, or contribute.",
        searchable: false,
        render: (setting) => {
          setting.setClass("mod-action");
          const link = setting.controlEl.createEl("a", {
            cls: "external-link",
            text: "View repository",
            href: "https://github.com/JonasDoesThings/obsidian-hide-folders",
            attr: {target: "_blank", rel: "noopener noreferrer"},
          });
          setting.settingEl.addEventListener("click", (event) => {
            if (!event.composedPath().includes(link)) link.click();
          });
        },
      },
      {
        name: "Donate",
        desc: "Support development of this plugin with a tip.",
        searchable: false,
        render: (setting) => {
          setting.addButton(button => {
            button.setCta().setButtonText("Buy me a coffee").onClick(() => {
              button.buttonEl.win.open("https://www.buymeacoffee.com/jonasdoesthings", "_blank", "noopener,noreferrer");
            });
            button.buttonEl.setCssProps({
              "--interactive-accent": "#ff813f",
              "--interactive-accent-hover": "#ff9b66",
              "--text-on-accent": "#24140b",
              "--input-height": "36px",
            });
            const icon = button.buttonEl.createSpan({prepend: true, attr: {"aria-hidden": "true"}});
            setIcon(icon, "coffee");
            icon.appendText("\u00a0");
          });
        },
      },
      {
        type: "page",
        name: "Experimental settings",
        items: [
          {
            name: "Quick Explorer compatibility",
            desc: "Apply the folder hiding rules in the Quick Explorer community plugin by pjeby.",
            render: (setting) => {
              setting.addToggle(toggle => toggle
                .setValue(this.plugin.settings.enableCompatQuickExplorer)
                .onChange(async (value) => {
                  this.plugin.settings.enableCompatQuickExplorer = value;
                  await this.plugin.saveSettings();
                }));
            },
          },
        ],
      },
    ] satisfies SettingDefinitionItem[];
  }

  // Obsidian versions before 1.13 use display() to render the settings tab.
  override display(): void {
    const {containerEl} = this;
    containerEl.empty();

    for (const definition of this.getSettingDefinitions()) {
      if (definition.type === "page") {
        const details = containerEl.createEl("details");
        details.createEl("summary", {text: definition.name});
        for (const {name, desc, render} of definition.items) {
          render(new Setting(details).setName(name).setDesc(desc));
        }
      } else {
        const {name, desc, render} = definition;
        render(new Setting(containerEl).setName(name).setDesc(desc));
      }
    }
  }
}

export function getFolderNameWithoutPrefix(folderName: string) {
  if (folderName.toLowerCase().startsWith("endswith::")) {
    return folderName.substring("endsWith::".length).trim();
  } else if (folderName.toLowerCase().startsWith("startswith::")) {
    return folderName.substring("startsWith::".length).trim();
  } else {
    return folderName;
  }
}
