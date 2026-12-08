import {debounce} from "obsidian";
import {getFolderNameWithoutPrefix, HideFoldersPluginSettings} from "../main";

/**
 * Describes how to hide folders that another plugin renders into the document.
 * Only suitable for plain (non-virtualized) DOM; the core file explorer is
 * handled separately in file-explorer.ts.
 */
export interface DocumentSelectorCompatLayer {
  isEnabled: (pluginSettings: HideFoldersPluginSettings) => boolean;
  getAdditionalDocumentSelectorStringForFolder: (folderName: string, pluginSettings: HideFoldersPluginSettings) => string;
  shouldMutationRecordTriggerFolderReProcessing: (mutationRecord: MutationRecord) => boolean;
}

const HIDDEN_CLASS = "obsidian-hide-folders--hidden";

/**
 * Applies a DocumentSelectorCompatLayer: watches the document while the layer is
 * enabled and hides matching elements with inline styles.
 */
export class CompatLayerController {
  private readonly layer: DocumentSelectorCompatLayer;
  private readonly getSettings: () => HideFoldersPluginSettings;
  private readonly hiddenElements = new Set<HTMLElement>();
  private destroyed = false;
  private readonly observer = new MutationObserver(records => {
    if (records.some(record => this.layer.shouldMutationRecordTriggerFolderReProcessing(record))) {
      this.process();
    }
  });

  constructor(layer: DocumentSelectorCompatLayer, getSettings: () => HideFoldersPluginSettings) {
    this.layer = layer;
    this.getSettings = getSettings;
  }

  /** Starts or stops observing the document depending on the current settings. */
  sync() {
    if (this.destroyed) return;
    if (this.isEnabled()) {
      this.observer.observe(window.document, {childList: true, subtree: true});
      this.process();
    } else {
      this.stop();
    }
  }

  /** Re-applies hiding, e.g. after a file or folder was renamed. */
  refresh() {
    if (this.isEnabled()) this.process();
  }

  /** Stops observing and un-hides everything. Call on plugin unload. */
  destroy() {
    this.destroyed = true;
    this.stop();
  }

  private isEnabled() {
    const settings = this.getSettings();
    return settings.areFoldersHidden && this.layer.isEnabled(settings);
  }

  private stop() {
    this.observer.disconnect();
    this.process.cancel();
    this.clear();
  }

  private clear() {
    for (const element of this.hiddenElements) {
      element.setCssProps({height: "", display: "", overflow: ""});
      element.removeClass(HIDDEN_CLASS);
    }
    this.hiddenElements.clear();
  }

  private readonly process = debounce(() => {
    if (this.destroyed || !this.isEnabled()) return;

    const settings = this.getSettings();
    this.clear();
    for (const folderName of settings.attachmentFolderNames) {
      if (getFolderNameWithoutPrefix(folderName).trim() === "") continue;
      const selector = this.layer.getAdditionalDocumentSelectorStringForFolder(folderName, settings);
      window.document.querySelectorAll<HTMLElement>(selector).forEach(element => {
        element.addClass(HIDDEN_CLASS);
        element.setCssProps({height: "0", display: "none", overflow: "hidden"});
        this.hiddenElements.add(element);
      });
    }
  }, 10, false);
}
