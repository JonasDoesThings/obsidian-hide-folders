import {App, Plugin, PluginSettingTab, TAbstractFile, TFolder, setIcon, Setting} from "obsidian";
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

  display(): void {
    const {containerEl} = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Folders to hide")
      // eslint-disable-next-line obsidianmd/ui/sentence-case
      .setDesc("The names of the folders to hide, one per line. Either exact folder-names, startsWith::FOLDERPREFIX, or endsWith::FOLDERSUFFIX")
      .addTextArea(text => text
        // eslint-disable-next-line obsidianmd/ui/sentence-case
        .setPlaceholder("attachments\nendsWith::_attachments")
        .setValue(this.plugin.settings.attachmentFolderNames.join("\n"))
        .onChange(async (value) => {
          const newSettingsValue = value.split("\n");
          // remove removed folders from exclude list too
          await this.plugin.removeSpecificFoldersFromObsidianIgnoreList(this.plugin.settings.attachmentFolderNames.filter(e => !newSettingsValue.includes(e)));
          this.plugin.settings.attachmentFolderNames = newSettingsValue;
          await this.plugin.saveSettings();
          await this.plugin.updateObsidianIgnoreList();
      }));

    new Setting(containerEl)
      .setName("Ignore upper/lowercase")
      // eslint-disable-next-line obsidianmd/ui/sentence-case
      .setDesc("If enabled, 'SOMEFOLDER', 'someFolder', or 'sOmeFoldEr' will all be treated the same and matched.")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.matchCaseInsensitive)
        .onChange(async (value) => {
          // remove all folders and re-add them later in the update function
          await this.plugin.removeSpecificFoldersFromObsidianIgnoreList(this.plugin.settings.attachmentFolderNames);
          this.plugin.settings.matchCaseInsensitive = value;
          await this.plugin.saveSettings();
          await this.plugin.updateObsidianIgnoreList();
      }));

    new Setting(containerEl)
      .setName("Hide folders")
      .setDesc("If the configured folders should be hidden or not")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.areFoldersHidden)
        .onChange(async (value) => {
          this.plugin.settings.areFoldersHidden = value;
          await this.plugin.saveSettings();
          await this.plugin.updateObsidianIgnoreList();
      }));

   new Setting(containerEl)
      .setName("Add hidden folders to Obsidian exclusion-list")
      .setDesc("Excluded files will be hidden in search, graph view, and unlinked mentions, less noticeable in quick switcher and link suggestions.")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.addHiddenFoldersToObsidianIgnoreList)
        .onChange(async (value) => {
          this.plugin.settings.addHiddenFoldersToObsidianIgnoreList = value;
          await this.plugin.saveSettings();
          await this.plugin.updateObsidianIgnoreList(!value);
      }));

   new Setting(containerEl)
     // eslint-disable-next-line obsidianmd/ui/sentence-case
      .setName("Hide bottom status-bar \"Folders are Hidden\" indicator")
      .setDesc("If enable there will be no bottom-bar indicator-text telling you if this plugin is active.")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.hideBottomStatusBarIndicatorText)
        .onChange(async (value) => {
          this.plugin.settings.hideBottomStatusBarIndicatorText = value;
          if(value) {
            this.plugin.statusBarItem?.remove();
            this.plugin.statusBarItem = undefined;
          } else {
            this.plugin.createBottomStatusBarIndicatorTextItem();
          }
          await this.plugin.saveSettings();
      }));

    containerEl.createEl("br");

    new Setting(containerEl)
      .setName("GitHub")
      .setDesc("Report issues or ideas, see the source code and contribute.")
      .addButton(button =>  button
        .buttonEl.innerHTML = '<a href="https://github.com/JonasDoesThings/obsidian-hide-folders" target="_blank">obsidian-hide-folders</a>',
      );

    new Setting(containerEl)
      .setName("Donate")
      .setDesc("If you like this open-source plugin, consider a small tip to support my unpaid work.")
      .addButton((button) => button
        .buttonEl.outerHTML = "<a href='https://www.buymeacoffee.com/jonasdoesthings' target='_blank'><img src='https://cdn.buymeacoffee.com/buttons/default-orange.png' alt='Buy Me A Coffee' height='27' width='116'></a>",
      );

    containerEl.createEl("br");

    const experimentalSettingsContainerEl = containerEl.createEl("details");
    const experimentalSettingsTitleEl = experimentalSettingsContainerEl.createEl("summary");
    // eslint-disable-next-line obsidianmd/ui/sentence-case
    experimentalSettingsTitleEl.innerText = "Experimental & Unstable Settings";

    new Setting(experimentalSettingsContainerEl)
      .setName("Compatibility: quick-explorer by pjeby")
      // eslint-disable-next-line obsidianmd/ui/sentence-case
      .setDesc("Also hide hidden folders in the https://github.com/pjeby/quick-explorer plugin. Not affiliated with quick-explorer's author.")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.enableCompatQuickExplorer)
        .onChange(async (value) => {
          this.plugin.settings.enableCompatQuickExplorer = value;
          await this.plugin.saveSettings();
        }));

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
