import {TAbstractFile, TFolder, View} from "obsidian";

interface ExplorerItem {
  el?: HTMLElement;
  file?: TAbstractFile;
}

interface FileExplorerTree {
  focusedItem?: ExplorerItem | null;
  selectedDoms?: Set<ExplorerItem>;
  deselectItem?: (item: ExplorerItem) => void;
  setFocusedItem?: (item: ExplorerItem | null) => void;
  infinityScroll?: {invalidateAll?: () => void};
}

export interface FileExplorerView extends View {
  getSortedFolderItems: (this: FileExplorerView, folder: TFolder) => ExplorerItem[];
  fileItems?: Record<string, ExplorerItem | undefined>;
  requestSort?: () => void;
  sort?: () => void;
  revealInFolder?: (this: FileExplorerView, file: TAbstractFile) => void;
  tree?: FileExplorerTree;
}

export type ExplorerItemFilter = (file: TAbstractFile) => boolean;

export function isFilterableFileExplorer(view: View): view is FileExplorerView {
  const explorer = view as Partial<FileExplorerView>;
  return typeof explorer.getSortedFolderItems === "function" &&
    (typeof explorer.requestSort === "function" || typeof explorer.sort === "function");
}

type MethodKey<T> = {
  [K in keyof T]: NonNullable<T[K]> extends (this: T, ...args: never[]) => unknown ? K : never;
}[keyof T];

function wrapInstanceMethod<T extends object, K extends MethodKey<T>>(
  target: T,
  key: K,
  createWrapper: (callOriginal: NonNullable<T[K]>) => NonNullable<T[K]>,
): () => void {
  type Fn = (this: T, ...args: unknown[]) => unknown;
  const original = target[key] as Fn;
  const originalDescriptor = Object.getOwnPropertyDescriptor(target, key);
  const prototype = Object.getPrototypeOf(target) as T;

  // Resolve prototype methods dynamically so sorting plugins patching the
  // prototype after us still supply the native order.
  const callOriginal = function (this: T, ...args: unknown[]) {
    const fn = (originalDescriptor ? original : prototype[key]) as Fn | undefined;
    return fn?.apply(this, args);
  } as NonNullable<T[K]>;

  const wrapped = createWrapper(callOriginal);
  target[key] = wrapped;

  return () => {
    // Another plugin may have wrapped our method since it was installed.
    if (target[key] !== wrapped) return;
    if (originalDescriptor) {
      Object.defineProperty(target, key, originalDescriptor);
    } else {
      Reflect.deleteProperty(target, key);
    }
  };
}

/**
 * TEMPORARY MIGRATION: drop in one of the next releases.
 *
 * Plugin versions <= 1.5.3 hid explorer rows with inline styles and the
 * `obsidian-hide-folders--hidden` class. Obsidian can update the plugin without
 * recreating the explorer, so those styles would survive the update (including on
 * currently detached virtual rows). Once enough users have upgraded past 1.5.3,
 * delete this function and the marked call site in `filterFileExplorer`.
 */
function tempMigrationClearLegacyHiddenStyles(view: FileExplorerView): boolean {
  let cleared = false;
  const fileItems = view.fileItems ?? {};
  for (const path of Object.keys(fileItems)) {
    const el = fileItems[path]?.el;
    if (!el?.classList.contains("obsidian-hide-folders--hidden")) continue;
    el.setCssProps({height: "", display: "", overflow: ""});
    el.removeClass("obsidian-hide-folders--hidden");
    cleared = true;
  }
  return cleared;
}

export function filterFileExplorer(
  view: FileExplorerView,
  getFilter: () => ExplorerItemFilter | undefined,
): () => void {
  let currentGetFilter: typeof getFilter | undefined = getFilter;

  const unpatches = [
    wrapInstanceMethod(view, "getSortedFolderItems", callOriginal => function (folder) {
      const items = callOriginal.call(this, folder);
      const shouldHide = currentGetFilter?.();
      if (!shouldHide) return items;
      // Obsidian installs this list as the folder's virtual children before layout.
      return items.filter(item => !item?.file || !shouldHide(item.file));
    }),
  ];

  if (typeof view.revealInFolder === "function") {
    unpatches.push(
      wrapInstanceMethod(view, "revealInFolder", callOriginal => function (file) {
        const shouldHide = currentGetFilter?.();
        if (shouldHide && file && isHidden(file, shouldHide)) return;
        return callOriginal.call(this, file);
      }),
    );
  }

  const filter = currentGetFilter?.();
  // TEMPORARY MIGRATION (see tempMigrationClearLegacyHiddenStyles): drop this
  // branch in one of the next releases and keep only the `else if (filter)` part.
  if (tempMigrationClearLegacyHiddenStyles(view)) {
    clearHiddenSelection(view, filter);
    // Re-sort synchronously before invalidating cached row heights so legacy
    // hidden items do not flash before a debounced sort runs.
    if (view.sort && view.fileItems) {
      view.sort();
    } else {
      view.requestSort?.();
    }
    view.tree?.infinityScroll?.invalidateAll?.();
  } else if (filter) {
    refreshFileExplorer(view, filter);
  }

  return () => {
    currentGetFilter = undefined;
    for (const unpatch of unpatches) unpatch();
  };
}

export function isHidden(file: TAbstractFile, shouldHide: ExplorerItemFilter) {
  if (shouldHide(file)) return true;
  for (let folder = file.parent; folder && !folder.isRoot(); folder = folder.parent) {
    if (shouldHide(folder)) return true;
  }
  return false;
}

export function clearHiddenSelection(view: FileExplorerView, shouldHide?: ExplorerItemFilter) {
  if (!shouldHide) return;
  const tree = view.tree;
  tree?.selectedDoms?.forEach(item => {
    if (item?.file && isHidden(item.file, shouldHide)) {
      tree.deselectItem?.(item);
    }
  });
  const focusedFile = tree?.focusedItem?.file;
  if (focusedFile && isHidden(focusedFile, shouldHide)) {
    tree.setFocusedItem?.(null);
  }
}

export function refreshFileExplorer(view: FileExplorerView, shouldHide?: ExplorerItemFilter) {
  clearHiddenSelection(view, shouldHide);
  if (view.requestSort) {
    view.requestSort();
  } else if (view.sort && view.fileItems) {
    view.sort();
  }
}
