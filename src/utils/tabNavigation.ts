/** The small part of SiYuan's runtime Tab model needed for navigation. */
export interface RuntimeTab {
  id?: string;
  headElement?: HTMLElement;
  panelElement?: HTMLElement;
  model?: any;
  parent?: { switchTab?: (head: HTMLElement, pushBack?: boolean, update?: boolean) => void };
}

export interface TabPreference {
  activeTab?: RuntimeTab | null;
  rememberedId?: string | null;
}

const DOCK_LAYOUT = '.layout__dockl, .layout__dockr, .layout__dockb';

/** Standalone windows need not have .layout__center; exclude dock panes instead. */
export function isLiveCenterTab(tab: RuntimeTab): boolean {
  const head = tab?.headElement;
  return !!head?.isConnected && !!head.closest('.layout-tab-bar') && !head.closest(DOCK_LAYOUT);
}

export function getDocumentRootId(tab?: RuntimeTab | null): string | undefined {
  const block = tab?.model?.editor?.protyle?.block;
  const id = block?.rootID || block?.id;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

/** item--focus is per pane and does not identify the active pane in a split layout. */
function preferTab(tabs: RuntimeTab[], { activeTab, rememberedId }: TabPreference): RuntimeTab | undefined {
  const active = tabs.find(tab => tab === activeTab || !!tab.id && tab.id === activeTab?.id);
  if (active) return active;
  const remembered = rememberedId && tabs.find(tab => tab.id === rememberedId);
  if (remembered) return remembered;
  let latest = tabs[0];
  const activeTime = (tab?: RuntimeTab) => {
    const value = Number(tab?.headElement?.dataset.activetime);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  for (const tab of tabs) if (activeTime(tab) > activeTime(latest)) latest = tab;
  return latest;
}

export function selectThingsTab(tabs: readonly RuntimeTab[], pluginName: string, preference: TabPreference = {}): RuntimeTab | undefined {
  return preferTab(tabs.filter(tab => isLiveCenterTab(tab) && (
    tab.model?.type === `${pluginName}things_tab` || tab.model?.type === 'things_tab' ||
    tab.headElement?.dataset.thingsTab === 'true'
  )), preference);
}

export function selectDocumentTab(tabs: readonly RuntimeTab[], preference: TabPreference = {}): RuntimeTab | undefined {
  return preferTab(tabs.filter(tab => isLiveCenterTab(tab) && !!getDocumentRootId(tab)), preference);
}

/** Activate the actual pane even if its tab already carries item--focus. */
export function activateRuntimeTab(tab?: RuntimeTab | null, head?: HTMLElement | null): boolean {
  const target = head?.isConnected ? head : tab?.headElement;
  if (!target?.isConnected) return false;
  if (tab?.headElement === target && typeof tab.parent?.switchTab === 'function') {
    try {
      tab.parent.switchTab(target, true, true);
      return true;
    } catch {
      // A layout rebuild can leave a connected head with an obsolete parent.
      // Fall back to the host's ordinary pointer activation path.
    }
  }
  const view = target.ownerDocument?.defaultView;
  const MouseEventClass = view?.MouseEvent || globalThis.MouseEvent;
  if (typeof MouseEventClass !== 'function') return false;
  for (const type of ['mousedown', 'mouseup', 'click']) {
    target.dispatchEvent(new MouseEventClass(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'mousedown' ? 1 : 0,
      detail: 1, view: view || undefined,
    }));
  }
  return true;
}
