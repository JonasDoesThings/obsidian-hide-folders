import {DocumentSelectorCompatLayer} from "./compatlayer";
import {getFolderNameWithoutPrefix, HideFoldersPluginSettings} from "../main";

/**
 * Compatibility for https://github.com/pjeby/quick-explorer/
 */
export const CompatQuickExplorer: DocumentSelectorCompatLayer = {
  isEnabled: (pluginSettings) => pluginSettings.enableCompatQuickExplorer,

  getAdditionalDocumentSelectorStringForFolder: function (folderName: string, pluginSettings: HideFoldersPluginSettings): string {
    if(folderName.toLowerCase().startsWith("endswith::")) {
      return `.is-qe-folder[data-file-path$="${getFolderNameWithoutPrefix(folderName)}"${pluginSettings.matchCaseInsensitive ? " i" : ""}]`;
    } else if(folderName.toLowerCase().startsWith("startswith::")) {
      return `.is-qe-folder[data-file-path^="${getFolderNameWithoutPrefix(folderName)}"${pluginSettings.matchCaseInsensitive ? " i" : ""}], .is-qe-folder[data-file-path*="/${getFolderNameWithoutPrefix(folderName)}"${pluginSettings.matchCaseInsensitive ? " i" : ""}]`;
    } else {
      return `.is-qe-folder[data-file-path$="/${folderName.trim()}"${pluginSettings.matchCaseInsensitive ? " i" : ""}], .is-qe-folder[data-file-path="${folderName.trim()}"${pluginSettings.matchCaseInsensitive ? " i" : ""}]`;
    }
  },

  shouldMutationRecordTriggerFolderReProcessing: (record) => {
    for (const addedNode of record.addedNodes) {
      if(!(addedNode.instanceOf(Element))) continue;
      if (!addedNode.tagName) continue;

      if(addedNode.classList.contains("qe-popup-menu")) {
        // Anchor the root menu above the status bar as its visible rows change.
        const doc = addedNode.ownerDocument;
        const rootMenu = doc.querySelector<HTMLElement>(".qe-popup-menu");
        if (!rootMenu) return true;
        const statusBar = doc.querySelector(".status-bar")?.getBoundingClientRect();
        const bottom = statusBar?.height ? Math.max(0, rootMenu.win.innerHeight - statusBar.top) : 0;
        rootMenu.setCssProps({
          top: "",
          bottom: `${bottom}px`,
        });

        return true;
      }
    }

    if(record.target?.parentElement?.classList.contains("is-qe-folder")) {
      return true;
    }

    return false;
  },
};
