import {
  Plugin,
  showMessage,
  Dialog,
  openTab,
  openMobileFileById,
  getFrontend,
  getActiveTab,
  getAllTabs,
  expandDocTree,
  fetchSyncPost,
  confirm as siyuanConfirm,
} from "siyuan";

import "./index.scss";
import App from "@/components/App.svelte";
import MobileApp from "@/components/MobileApp.svelte";
import MobileTaskPage from "@/components/MobileTaskPage.svelte";
import { StoreManager } from "@/stores";
import { MIGRATION_STAGES, migrationCounts, migrationIssues } from './storage/migrationView';
import { CODEX_SKILL_MARKDOWN } from './kernel/skillBundle';
import { agentBaseUrl, windowsInstallCommand } from './utils/agentInstall';
import type { StoreEvent, ViewType } from "@/types";
import { SettingUtils } from "./libs/setting-utils";
import { ICON_SPRITE, getViewIconId } from "@/icons";
import { ReminderService } from "@/reminder";
import { TAG_PALETTE, nextTagColor } from "@/utils/colors";
import { renderMarkdown } from "@/utils/markdown";
import {
  ACTIVE_SYNC_DOCK_RESTORE_TTL,
  DOCK_RESTORE_RETRY_DELAYS,
  POST_SYNC_DOCK_RESTORE_TTL,
  createDockRestoreIntent,
  isDockRestoreIntentValid,
} from "@/utils/dockRestore";
import {
  loadGitHubRelease,
  diagnoseGitHubResponse,
  formatGitHubDiagnostics,
  expectedSha256,
  readGitHubPackage,
  resolveGitHubUpdate,
  type GitHubRelease,
  type GitHubUpdate,
  type GitHubRequestDiagnostic,
} from "@/utils/githubUpdater";
import { hasThingsSyncIgnore, readSyncIgnore, setThingsSyncIgnored } from "@/utils/pluginSync";
import { configureAccountAI, closeAccountAI } from '@/services/accountAI';
import { createSettingsDraft } from '@/utils/settingsDraft';
import { createAISettingsView } from '@/components/aiSettingsView';
import { setRefreshButton } from '@/utils/settingsRefreshButton';
import { activateRuntimeTab, getDocumentRootId, selectDocumentTab, selectThingsTab, type RuntimeTab } from '@/utils/tabNavigation';
import { resetAiChat, type AIComposerContext } from "@/stores/aiChat";

const STORAGE_NAME = "things-config";
const TAB_TYPE = "things_tab";
const SYNC_DOCK_RESTORE_KEY = "siyuan-things:dock-open-before-sync";
const AI_CONTEXT_MIME = "application/x-siyuan-things-context";
const AI_CONTEXT_DROP_EVENT = "things-ai-context-drop";
const GITHUB_UPDATE_PENDING_KEY = "siyuan-things:github-update-pending";
const GITHUB_UPDATE_MONITOR_KEY = "__siyuanThingsUpdateMonitor";
const GITHUB_UPDATE_CARD_STYLE = `<style data-things-update-card-style>
  .things-update-dialog .b3-dialog__container{overflow:hidden;border-radius:18px}
  .things-update-dialog .b3-dialog__header{display:none}
  .things-update-dialog .things-update-card{box-sizing:border-box;width:100%;padding:20px 22px 18px;text-align:left}
  .things-update-dialog .things-update-card__title{color:var(--b3-theme-on-background);font-size:18px;font-weight:600;line-height:26px}
  .things-update-dialog .things-update-card__detail{margin-top:4px;color:var(--b3-theme-on-surface-light);font-size:13px;line-height:20px}
  .things-update-dialog .things-update-card__progress-row{display:flex;align-items:center;gap:12px;margin-top:16px}
  .things-update-dialog .things-update-card__progress{position:relative;flex:1;height:5px;overflow:hidden;border-radius:999px;background:var(--b3-theme-surface-light)}
  .things-update-dialog .things-update-card__progress.is-error .things-update-card__progress-value{background:var(--b3-theme-error)}
  .things-update-dialog .things-update-card__progress.is-indeterminate .things-update-card__progress-value{width:38%!important;animation:things-update-progress-slide 1.1s ease-in-out infinite}
  .things-update-dialog .things-update-card__progress-value{width:0;height:100%;border-radius:inherit;background:var(--b3-theme-primary);transition:width .18s ease}
  .things-update-dialog .things-update-card__status{flex:0 0 auto;min-width:64px;color:var(--b3-theme-on-surface-light);font-size:12px;line-height:18px;text-align:right;white-space:nowrap}
  .things-update-dialog .things-update-card__actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}
  .things-update-dialog .things-update-card__button{min-width:88px;height:32px;padding:0 14px;border:1px solid var(--b3-border-color);border-radius:6px;background:transparent;color:var(--b3-theme-on-background);font:inherit;font-size:12px;cursor:pointer}
  .things-update-dialog .things-update-card__button:hover{background:var(--b3-theme-surface-light)}
  .things-update-dialog .things-update-card__button.is-primary{border-color:var(--b3-theme-primary);background:var(--b3-theme-primary);color:var(--b3-theme-on-primary)}
  @keyframes things-update-progress-slide{from{transform:translateX(-120%)}to{transform:translateX(270%)}}
</style>`;
declare const __PLUGIN_VERSION__: string;
declare const __PLUGIN_CHANGELOG__: string;

type GitHubUpdatePhase = "checking" | "downloading" | "verifying" | "installing" | "success" | "latest" | "error";
type GitHubUpdateStatus = {
  phase: GitHubUpdatePhase;
  message: string;
  percent: number;
};
type GitHubUpdateReporter = (status: GitHubUpdateStatus) => void;
type PreparedGitHubUpdate = { release: GitHubRelease; update: GitHubUpdate };

export default class ThingsPlugin extends Plugin {
  private store: StoreManager;
  private reminderService: ReminderService;
  private settingUtils: SettingUtils;
  private dockElement: HTMLElement | null = null;
  private thingsDockType = "things_nav";
  private dockRestoreTimers: number[] = [];
  private dockRestoreRevision = 0;
  private syncInProgress = false;
  private pluginMenuObserver: MutationObserver | null = null;
  private unsubTaskChange: (() => void) | null = null;
  private unsubDockRefresh: Array<() => void> = [];
  private boundBlockIconEvent = (event: any) => this.blockIconEvent(event);
  private startupUpdateTimer: number | null = null;
  private pendingExternalEntities = new Set<string>();
  private activeRenameCleanup: (() => void) | null = null;
  private thingsApp: any = null; // 当前标签页的 Svelte 组件实例
  private mobileApp: any = null; // 移动端 Dock 内的一级导航
  private mobileTaskApp: any = null; // 移动端主界面的独立任务页
  private mobileTaskHost: HTMLElement | null = null;
  private isMobileFrontend = false;
  private thingsTab: any = null; // 当前标签页的 Tab 实例
  private thingsTabElement: HTMLElement | null = null; // 当前自定义页签内容节点（布局重建后仍可判断应用是否存活）
  private openingThingsTab: Promise<any> | null = null;
  private currentThingsView: ViewType = "today";
  private currentThingsViewId: string | undefined = undefined;
  private sidebarFollowRevision = 0;
  private dockNavigationRevision = 0;
  private dockNavigationTimer: number | null = null;
  private tabActivationDepth = 0;
  private lastDocumentTabId: string | undefined;
  private lastDocumentId: string | undefined;
  private githubUpdatePromise: Promise<void> | null = null;
  private githubUpdateDiagnostics: GitHubRequestDiagnostic[] = [];
  private githubDiagnosticSiYuanVersion = '未读取';
  private settingsCategory = 'general';
  private accountSettingsDisposers = new Set<() => void>();
  private githubUpdateAbortController: AbortController | null = null;
  private githubUpdateCancelable = false;
  private githubUpdateMonitorStop: (() => void) | null = null;
  private githubUpdateResultTimer: number | null = null;
  private githubUpdateDialogs = new Set<Dialog>();
  private githubUpdateCompletionPending = false;
  private githubUpdateHandoffActive = false;
  private unloaded = false;
  private storageRefreshTimer: number | null = null;
  private storageRefreshListening = false;
  private storageRefreshBusy = false;
  private storageRefreshWarningShown = false;
  private kernelChangeListening = false;
  private kernelChangeRetryTimer: number | null = null;
  private dataServicesReady = false;
  private dataServicesPromise: Promise<void> | null = null;
  private startupTask: Promise<void> | null = null;
  private navigationPriority: { root: HTMLElement; dock: any } | null = null;
  private createCardCleanup: ((immediate?: boolean) => void) | null = null;
  private createCardKind: 'project' | 'area' | 'tag' | null = null;
  private tagPaletteCleanup: ((immediate?: boolean) => void) | null = null;
  private tagPaletteTagId: string | null = null;
  private deletingEntityIds = new Set<string>();

  public releaseThingsNavigation(root?: HTMLElement) {
    const priority = this.navigationPriority;
    if (!priority || (root && priority.root !== root)) return;
    this.navigationPriority = null;
    priority.dock.clearResponsiveManualOverride?.();
    priority.dock.adjustResponsiveCenterLayout?.();
  }

  // Hand control back to SiYuan from the visible width on a manual resize.
  private handleDockResizeStart = (event: MouseEvent) => {
    const surface = this.dockElement;
    if (event.button !== 0 || !surface || surface.classList.contains('is-user-sized')) return;
    const left = this.getRuntimeLayout()?.leftDock;
    const target = event.target as Element;
    if (!left || !(left.resizeElement?.contains(target) || target.closest?.('.layout__dockresize--lr'))) return;
    const host = left.layout?.element as HTMLElement;
    if (!host?.contains(surface) || !surface.getClientRects().length ||
        (!left.resizeElement?.contains(target) && !host.contains(target))) return;
    const width = host.clientWidth;
    if (!width) return;
    host.style.width = `${width}px`;
    surface.classList.add('is-user-sized');
  };

  /** Keep pinned navigation before AI while a single Things pane still fits. */
  public preserveThingsNavigation(root: HTMLElement, taskMinimum: number) {
    if (this.isMobileFrontend || this.unloaded || this.syncInProgress) return;
    const layout = this.getRuntimeLayout();
    const found = this.findDockModel(type => type.endsWith('things_nav'));
    const dock = found?.dock;
    const active = root.isConnected && root.getClientRects().length > 0 &&
      !root.closest('.fn__none') && this.getThingsDockButton()?.classList.contains('dock__item--active');
    const outer = layout?.centerLayout?.parent;
    const other = dock === layout?.leftDock ? layout?.rightDock : layout?.leftDock;
    const otherWidth = other?.pin && other?.isPanelVisible?.() && !other?.isFloating?.()
      ? other.layout.element.clientWidth : 0;
    const preferred = dock?.getResponsivePreferredSize?.();
    const width = dock === layout?.leftDock && dock?.layout?.element?.clientWidth && !dock.isResponsiveFloating?.()
      ? Math.min(preferred, dock.layout.element.clientWidth) : preferred;
    // Split editors must retain SiYuan's own minimum-width policy.
    const singlePane = layout?.centerLayout?.children?.length === 1;
    const fits = outer?.element?.clientWidth - width - otherWidth - 24 >= taskMinimum;
    if (!active || !singlePane || !dock?.pin || !fits) {
      this.releaseThingsNavigation(root);
      return;
    }
    if (!dock.prepareForManualResize || !dock.setResponsiveFloating ||
        !dock.hasResponsiveManualOverride || !dock.clearResponsiveManualOverride) return;
    if (!dock.hasResponsiveManualOverride()) {
      this.releaseThingsNavigation();
      dock.prepareForManualResize();
      this.navigationPriority = { root, dock };
    }
    if (dock.isResponsiveFloating?.()) {
      dock.setResponsiveFloating(false, width);
    }
  }

  private initializeDataServices(): Promise<void> {
    if (this.dataServicesReady || this.unloaded) return Promise.resolve();
    if (!this.dataServicesPromise) {
      this.dataServicesPromise = (async () => {
        await this.store.loadAll();
        if (this.unloaded) return;
        await this.settingUtils.load();
        if (this.unloaded) return;
        await this.reminderService.start();
        if (this.unloaded) { this.reminderService.stop(); return; }
        this.dataServicesReady = true;
        if (!this.isMobileFrontend) {
          this.thingsApp?.$set?.({ aiEnabled: this.settingUtils.get("aiEnabled") !== false });
          window.dispatchEvent(new Event("things-ai-config-change"));
        }
      })().finally(() => { this.dataServicesPromise = null; });
    }
    return this.dataServicesPromise;
  }

  private async refreshStorage(): Promise<void> {
    if (this.unloaded) return;
    if (this.dataServicesReady) await this.store.loadAll();
    else await this.initializeDataServices();
    if (this.unloaded) return;
    this.storageRefreshWarningShown = false;
    if (this.isMobileFrontend) this.mobileApp?.refresh?.();
    else if (this.dockElement) this.updateCounts(this.dockElement);
  }

  private handleStorageFocus = async () => {
    if (this.unloaded || this.syncInProgress || this.storageRefreshBusy ||
      !this.store || this.store.hasPendingWrites || (this.dataServicesReady && this.store.storage.mode !== 'database') ||
      document.visibilityState !== 'visible') return;
    // Keep draft baselines stable while the user is editing, picking dates or sorting.
    if (document.querySelector('.task-card.is-expanded, .task-card.is-swipe-selected, .task-card__dropdown, ' +
      '.entity-notes__editor, .things-create-card, .things-palette-pop, .things-nav-row__input, ' +
      '.project-panel__notes-wrap--editing, .area-panel__notes-wrap--editing, .task-list__heading-input, ' +
      '.project-menu__popup, .task-card.is-dragging, .is-heading-dragging, .things-drag-indicator, body.things-is-dragging, body.things-touch-sorting') ||
      document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return;
    this.storageRefreshBusy = true;
    try {
      await this.refreshStorage();
    } catch (error) {
      // The kernel closes SQLite during shutdown (and may briefly reopen it
      // during sync). Keep the last snapshot; focus/the existing timer can
      // refresh later if this window remains open. Do not retry on shutdown.
      if (this.unloaded || this.isDatabaseClosed(error)) return;
      if (!this.storageRefreshWarningShown) {
        showMessage(`Things 数据库刷新失败：${(error as Error).message}`, 7000, 'error');
        this.storageRefreshWarningShown = true;
      }
    } finally { this.storageRefreshBusy = false; }
  };
  private refreshDockSections(element: HTMLElement, sections?: Set<string>) {
    const shouldRenderAll = !sections;
    let changed = false;
    if ((shouldRenderAll || sections.has('projects')) && !element.querySelector('#things-projects .things-nav-row__input')) {
      if (this.renderProjects(element)) changed = true;
    }
    if ((shouldRenderAll || sections.has('areas')) && !element.querySelector('#things-areas .things-nav-row__input')) {
      if (this.renderAreas(element)) changed = true;
    }
    if ((shouldRenderAll || sections.has('tags')) && !element.querySelector('#things-tags .things-nav-row__input')) {
      if (this.renderTags(element)) changed = true;
    }
    if (changed || shouldRenderAll || sections?.has('tasks')) {
      this.updateCounts(element);
      this.restoreDockActiveState(element);
    }
  }

  private handleKernelExternalChange = async (payload?: { entities?: string[]; action?:string }) => {
    if (payload?.action === 'draft') { window.dispatchEvent(new Event('things-drafts')); return; }
    if (this.unloaded || this.syncInProgress || !this.store) return;
    if (Array.isArray(payload?.entities)) {
      for (const entity of payload.entities) this.pendingExternalEntities.add(entity);
    }
    const isEditing = !!(
      document.querySelector('.task-card.is-expanded, .task-card.is-swipe-selected, .task-card__dropdown, ' +
        '.entity-notes__editor, .things-create-card, .things-palette-pop, .things-nav-row__input, ' +
        '.project-panel__notes-wrap--editing, .area-panel__notes-wrap--editing, .task-list__heading-input, ' +
        '.project-menu__popup, .task-card.is-dragging, .is-heading-dragging, .things-drag-indicator, body.things-is-dragging, body.things-touch-sorting') ||
      document.activeElement?.matches('input, textarea, [contenteditable="true"]')
    );
    if (this.storageRefreshBusy || this.store.hasPendingWrites || isEditing) {
      if (this.kernelChangeRetryTimer !== null) window.clearTimeout(this.kernelChangeRetryTimer);
      this.kernelChangeRetryTimer = window.setTimeout(() => {
        this.kernelChangeRetryTimer = null;
        void this.handleKernelExternalChange();
      }, 1500);
      return;
    }
    const changedEntities = new Set(this.pendingExternalEntities);
    this.pendingExternalEntities.clear();
    this.storageRefreshBusy = true;
    try {
      await this.refreshStorage();
      if (!this.unloaded && !this.isMobileFrontend && this.dockElement &&
        (changedEntities.has('projects') || changedEntities.has('areas') || changedEntities.has('tags'))) {
        this.refreshDockSections(this.dockElement, changedEntities);
      }
    } catch (error) {
      if (this.unloaded || this.isDatabaseClosed(error)) return;
      console.warn('[Things] External change refresh failed:', error);
    } finally {
      this.storageRefreshBusy = false;
    }
  };
  private isDatabaseClosed(error: unknown): boolean {
    return /\bsql:\s*database is closed\b/i.test(error instanceof Error ? error.message : String(error));
  }
  private handleSyncStart = () => {
    this.cancelDockNavigation();
    if (this.isMobileFrontend) {
      this.syncInProgress = true;
      return;
    }
    const shouldRestoreDock = this.hasDockRestoreIntent() || this.isThingsDockOpen();
    this.syncInProgress = true;
    this.sidebarFollowRevision += 1;
    this.cancelDockRestoreTimers();
    if (shouldRestoreDock) {
      this.setDockRestoreIntent(ACTIVE_SYNC_DOCK_RESTORE_TTL);
    } else {
      this.clearDockRestoreIntent();
    }
  };
  private handleSyncEnd = async () => {
    try {
      // 同步可能替换插件数据文件，先刷新内存和侧边栏内容。
      await this.refreshStorage();
      if (!this.isMobileFrontend && this.dockElement) {
        this.renderDock(this.dockElement);
      }
    } catch (error) {
      if (!this.unloaded && !this.isDatabaseClosed(error)) {
        showMessage(`Things 同步后加载失败：${(error as Error).message}。可在设置中重新加载数据。`, 7000, 'error');
      }
    } finally {
      this.syncInProgress = false;
      if (this.unloaded) return;
      if (!this.isMobileFrontend && this.hasDockRestoreIntent()) {
        this.setDockRestoreIntent(POST_SYNC_DOCK_RESTORE_TTL);
      }
      if (!this.isMobileFrontend) this.scheduleDockRestoreAfterSync();
    }
  };
  private handleThingsDockButtonClick = (event: MouseEvent) => {
    if (this.isMobileFrontend || this.unloaded || this.tabActivationDepth || event.button !== 0) return;
    const target = event.target as Element | null;
    const dockButton = target?.closest?.('.dock__item') as HTMLElement | null;
    const dockType = dockButton?.dataset.type || "";
    if (!dockButton) return;
    this.cancelDockNavigation();
    this.sidebarFollowRevision++;
    const activeTab = getActiveTab() as any;
    this.rememberDocumentTab(activeTab);
    const isThings = dockType === this.thingsDockType || dockType === 'things_nav' || dockType === `${this.name}things_nav`;
    const isFile = dockType === 'file' && this.settingUtils?.get('tabFollowsSidebar') !== false;
    if (!isThings && !isFile) return;
    const wasDockOpen = dockButton.classList.contains("dock__item--active");
    if (this.hasDockRestoreIntent()) this.clearDockRestoreIntent();
    if (this.syncInProgress) return;
    const wasTargetActive = isThings
      ? selectThingsTab(activeTab ? [activeTab] : [], this.name) === activeTab && !!activeTab
      : !!getDocumentRootId(activeTab);
    const revision = this.dockNavigationRevision;
    // Native Dock clicks own the toggle. Navigation runs after that toggle, and
    // a newer click/sync/unload cancels this request before it can steal focus.
    this.dockNavigationTimer = window.setTimeout(() => {
      this.dockNavigationTimer = null;
      if (!this.isDockNavigationCurrent(revision)) return;
      if (wasDockOpen && wasTargetActive && !dockButton.classList.contains('dock__item--active')) return;
      void (async () => {
        if (isFile) { await this.activateDocumentFromDock(revision); return; }
        this.openThingsDock();
        await this.activateThingsFromDock(revision);
        if (!this.isDockNavigationCurrent(revision)) return;
        if (this.dockElement) this.setActive(this.dockElement, this.currentThingsView, this.currentThingsViewId);
      })().catch(error => {
        if (this.isDockNavigationCurrent(revision)) showMessage(`打开页面失败：${(error as Error).message}`, 7000, 'error');
      });
    }, 0);
  };

  private cancelDockNavigation(): void {
    this.dockNavigationRevision++;
    if (this.dockNavigationTimer !== null) window.clearTimeout(this.dockNavigationTimer);
    this.dockNavigationTimer = null;
  }

  private isDockNavigationCurrent(revision: number): boolean {
    return !this.unloaded && !this.syncInProgress && revision === this.dockNavigationRevision;
  }

  private getRuntimeTabs(): RuntimeTab[] {
    try { return getAllTabs() as RuntimeTab[]; } catch { return []; }
  }

  private getThingsRuntimeTab(): RuntimeTab | undefined {
    return selectThingsTab(this.getRuntimeTabs(), this.name, {
      activeTab: getActiveTab() as any, rememberedId: this.thingsTab?.id,
    });
  }

  private focusRuntimeTab(tab?: RuntimeTab | null, head?: HTMLElement | null): boolean {
    this.tabActivationDepth++;
    try { return activateRuntimeTab(tab, head); }
    finally { this.tabActivationDepth--; }
  }

  private adoptThingsRuntimeTab(tab: RuntimeTab): void {
    const content = tab.panelElement?.querySelector<HTMLElement>('[data-things-tab-content="true"]')
      || (tab.model as any)?.element as HTMLElement | undefined;
    this.thingsTab = tab;
    if (!content || (content as any).__thingsPlugin !== this) {
      this.thingsApp = null;
      this.thingsTabElement = null;
      return;
    }
    const app = (content as any).__thingsApp;
    if (app) { this.thingsApp = app; this.thingsTabElement = content; }
    const state = (content as any).__thingsView || (tab.model as any)?.data;
    if (state?.view) {
      this.currentThingsView = state.view;
      this.currentThingsViewId = state.viewId || undefined;
    }
  }

  private async activateThingsFromDock(revision: number): Promise<void> {
    if (!this.isDockNavigationCurrent(revision)) return;
    const tab = this.getThingsRuntimeTab();
    if (tab) { this.adoptThingsRuntimeTab(tab); this.focusRuntimeTab(tab); return; }
    this.recoverThingsTabReferences();
    if (this.hasLiveThingsTab()) {
      this.focusRuntimeTab(this.thingsTab, this.getLiveThingsTabHead());
      return;
    }
    if (this.focusExistingThingsTab()) return;
    if (this.openingThingsTab) {
      await this.openingThingsTab;
      if (this.isDockNavigationCurrent(revision)) await this.activateThingsFromDock(revision);
      return;
    }
    // A Dock entry opens the home page; the startup preference only applies at startup.
    await this.openThingsTab('today', undefined, undefined, false);
    if (this.isDockNavigationCurrent(revision)) {
      const opened = this.getThingsRuntimeTab() || this.thingsTab;
      if (opened) this.adoptThingsRuntimeTab(opened);
      this.focusRuntimeTab(opened, this.getLiveThingsTabHead());
    }
  }

  private rememberDocumentTab(tab?: RuntimeTab | null): void {
    const rootId = getDocumentRootId(tab);
    if (!rootId) return;
    this.lastDocumentTabId = tab?.id;
    this.lastDocumentId = rootId;
  }

  // Observation only: a Dock focus can emit switch-protyle too. Never open a
  // sidebar here, otherwise hiding the file tree would immediately reopen it.
  private handleDocumentTabSwitch = (event: any) => {
    if (this.isMobileFrontend || this.unloaded || this.syncInProgress) return;
    const protyle = event.detail?.protyle;
    if (!protyle) return;
    const tab = this.getRuntimeTabs().find(item => (item.model as any)?.editor?.protyle === protyle);
    if (tab) this.rememberDocumentTab(tab);
  };

  private async activateDocumentFromDock(revision: number): Promise<void> {
    if (!this.isDockNavigationCurrent(revision)) return;
    const tab = selectDocumentTab(this.getRuntimeTabs(), {
      activeTab: getActiveTab() as any, rememberedId: this.lastDocumentTabId,
    });
    if (tab) {
      this.rememberDocumentTab(tab);
      this.followDocumentTab((tab.model as any).editor.protyle);
      this.focusRuntimeTab(tab);
      return;
    }
    const fileDock = this.findDockModel(type => type === 'file');
    const selected = fileDock?.dock.data?.[fileDock.type]?.element?.querySelector(
      '.b3-list-item--focus[data-type="navigation-file"][data-node-id]') as HTMLElement | null;
    const id = selected?.dataset.nodeId || this.lastDocumentId;
    if (!id) return;
    const opened = await openTab({ app: this.app, doc: { id }, keepCursor: true });
    if (this.isDockNavigationCurrent(revision)) {
      this.rememberDocumentTab(opened as any);
      this.focusRuntimeTab(opened as any);
    }
  }

  /**
   * 思源不会让自定义标签页触发 switch-protyle，因此点击标签头后从活动 Tab
   * 模型判断是否为 Things，再同步对应 Dock。模型类型是插件 API 的稳定标识，
   * 不依赖标签标题或不同版本中易变化的 data-* 属性。
   */
  private handleThingsTabClick = (event: MouseEvent) => {
    if (this.isMobileFrontend || this.unloaded || this.tabActivationDepth || event.button !== 0) return;
    const target = event.target as Element | null;
    const head = target?.closest?.<HTMLElement>(".layout-tab-bar .item");
    if (!head) return;
    this.cancelDockNavigation();
    const revision = ++this.sidebarFollowRevision;
    if (this.syncInProgress || target?.closest('.item__close')) return;

    // 先让思源完成标签页聚焦，再读取活动 Tab，避免拿到点击前的文档模型。
    window.setTimeout(() => {
      if (this.unloaded || this.syncInProgress || revision !== this.sidebarFollowRevision || !head.isConnected) return;
      const activeTab = this.getRuntimeTabs().find(tab => tab.headElement === head || tab.id === head.dataset.id);
      if (!activeTab) return;
      this.rememberDocumentTab(activeTab);
      if (this.settingUtils?.get('tabFollowsSidebar') === false) return;
      const isThingsTab = selectThingsTab([activeTab], this.name) === activeTab;
      if (isThingsTab) {
        this.adoptThingsRuntimeTab(activeTab);
        this.openThingsDock();
        if (this.dockElement) {
          this.setActive(this.dockElement, this.currentThingsView, this.currentThingsViewId);
        }
        return;
      }

      // 仅响应顶部标签头的直接点击。不要监听全局 switch-protyle，后者也会在
      // Dock 聚焦等流程触发，导致用户刚收起文档 Dock 又被立即打开。
      const protyle = activeTab?.model?.editor?.protyle;
      if (protyle) this.followDocumentTab(protyle);
    }, 0);
  };

  /** 文档标签激活后打开文档树，并展开、选中该标签对应的根文档。 */
  private followDocumentTab(protyle: any) {
    const rootId = protyle?.block?.rootID || protyle?.block?.id;
    if (!rootId || getFrontend().includes("mobile")) return;

    const revision = ++this.sidebarFollowRevision;
    const fileDock = this.findDockModel((type) => type === "file");
    if (!fileDock) return;

    try {
      fileDock.dock.toggleModel(fileDock.type, true);
    } catch (error) {
      console.warn("[Things] Failed to activate document dock:", error);
      return;
    }

    void Promise.resolve().then(() => {
      if (!this.unloaded && !this.syncInProgress && revision === this.sidebarFollowRevision) {
        expandDocTree({ id: rootId, isSetCurrent: true });
      }
    }).catch((error) => {
      // 快速切换到其他标签后，不用旧请求覆盖新的侧边栏状态；这里只记录仍为
      // 当前请求的真实错误。expandDocTree 自身只更新文档树，不再切换 Dock。
      if (revision === this.sidebarFollowRevision) {
        console.warn("[Things] Failed to locate active document:", error);
      }
    });
  }
  private handleThingsNavigate = async (event: Event) => {
    this.cancelDockNavigation();
    const detail = (event as CustomEvent).detail || {};
    if (!detail.view) return;
    if (detail.openDock === true && !this.isMobileFrontend) this.openThingsDock();
    await this.openThingsTab(detail.view, detail.viewId, detail.searchQuery);
    if (detail.view === 'project' && detail.taskId) {
      window.dispatchEvent(new CustomEvent('things-reveal-project-task', { detail }));
    }
    if (!this.isMobileFrontend && this.dockElement) this.setActive(this.dockElement, detail.view, detail.viewId);
  };

  private getConfiguredThingsView(): ViewType {
    const configured = this.settingUtils?.get("defaultView") || "today";
    return configured === "none" ? "today" : configured as ViewType;
  }

  private hasLiveThingsTab(): boolean {
    if (!this.thingsApp) return false;
    // 同步可能只替换 Tab 外壳，使旧 Tab 引用断开；只要自定义内容节点仍在 DOM，
    // Svelte 应用就仍可直接更新，不能因旧 headElement 失效而判定为死页签。
    if (this.thingsTabElement?.isConnected) return true;
    // 自定义页签初始化时内容节点会先被记录，因此即使 Tab parent 尚未就绪，
    // 上面的 isConnected 也足以确认应用可复用。反之若内容和 Tab 都已脱离 DOM，
    // 说明这里只剩同步前的幽灵实例，必须走引用恢复或新建流程。
    if (!this.thingsTab) return false;
    const head = this.thingsTab.headElement as HTMLElement | undefined;
    const element = this.thingsTab.element as HTMLElement | undefined;
    return !!(head?.isConnected || element?.isConnected);
  }

  /**
   * 同步或布局恢复期间，SiYuan 可能暂时重建 Dock/Tab 模型，导致内存引用丢失，
   * 但页签头仍然存在。通过稳定标记和 SiYuan 自定义页签属性兜底查找，
   * 避免把“引用暂时丢失”误判成“页签不存在”。
   */
  private findExistingThingsTabHeads(): HTMLElement[] {
    const customId = `${this.name}${TAB_TYPE}`;
    const selectors = [
      '[data-things-tab="true"]',
      `.layout-tab-bar .item[data-type="${TAB_TYPE}"]`,
      `.layout-tab-bar .item[data-type="${customId}"]`,
      `.layout-tab-bar .item[data-id="${customId}"]`,
      `[data-type="${TAB_TYPE}"]`,
      `[data-type="${customId}"]`,
      `[data-id="${customId}"]`,
    ];
    const heads: HTMLElement[] = [];

    document.querySelectorAll<HTMLElement>(selectors.join(",")).forEach((element) => {
      const head = element.matches(".item") ? element : element.closest<HTMLElement>(".item");
      if (head?.isConnected && !heads.includes(head)) heads.push(head);
    });

    return heads;
  }

  private findExistingThingsTabHead(): HTMLElement | null {
    const heads = this.findExistingThingsTabHeads();
    return heads.find((head) => head.classList.contains("item--focus")) || heads[0] || null;
  }

  /** Close every Things custom tab, including tabs whose data-type was namespaced by SiYuan. */
  private closeThingsTabs(): void {
    const tabs = new Set<any>();
    if (this.thingsTab) tabs.add(this.thingsTab);
    document.querySelectorAll<HTMLElement>('[data-things-tab-content="true"]').forEach((element) => {
      const tab = (element as any).__thingsTab;
      if (tab) tabs.add(tab);
    });

    this.findExistingThingsTabHeads().forEach((head) => {
      const closeButton = head.querySelector<HTMLElement>(".item__close");
      closeButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    // A restored custom tab can temporarily have no close button. Fall back to the
    // Tab model that SiYuan exposes to custom page implementations.
    tabs.forEach((tab) => {
      const head = tab?.headElement as HTMLElement | undefined;
      if (!head?.isConnected) return;
      try {
        tab?.parent?.removeTab?.(tab.id);
      } catch (error) {
        console.warn("[Things] Failed to close a stale Things tab:", error);
      }
    });
  }

  private markThingsTab(tab: any, modelElement?: HTMLElement, app?: any) {
    const head = tab?.headElement as HTMLElement | undefined;
    if (head) head.dataset.thingsTab = "true";
    if (modelElement) {
      this.thingsTabElement = modelElement;
      modelElement.dataset.thingsTabContent = "true";
      (modelElement as any).__thingsPlugin = this;
      (modelElement as any).__thingsTab = tab || null;
      if (app) (modelElement as any).__thingsApp = app;
    }
  }

  /** 尝试从当前插件实例创建的内容节点恢复被布局重建清掉的内存引用。 */
  private recoverThingsTabReferences(): boolean {
    const elements = document.querySelectorAll<HTMLElement>('[data-things-tab-content="true"]');
    for (const element of elements) {
      if (!element.isConnected || (element as any).__thingsPlugin !== this) continue;
      const app = (element as any).__thingsApp;
      if (!app) continue;
      this.thingsApp = app;
      this.thingsTabElement = element;
      this.thingsTab = (element as any).__thingsTab || this.thingsTab;
      return true;
    }
    return false;
  }

  /** 聚焦仍存在的 Things 页签；返回 true 表示不得再创建新页签。 */
  private focusExistingThingsTab(activate = true): boolean {
    const tab = this.getThingsRuntimeTab();
    if (tab) {
      this.adoptThingsRuntimeTab(tab);
      if (activate) this.focusRuntimeTab(tab);
      return true;
    }
    const head = this.findExistingThingsTabHead();
    if (!head) return false;
    head.dataset.thingsTab = "true";
    if (activate) this.focusRuntimeTab(null, head);
    return true;
  }

  /** 返回布局重建后的当前页签头，旧 Tab 引用断开时自动回退到 DOM 查找。 */
  private getLiveThingsTabHead(): HTMLElement | null {
    const referencedHead = this.thingsTab?.headElement as HTMLElement | undefined;
    return referencedHead?.isConnected ? referencedHead : this.findExistingThingsTabHead();
  }

  /** Ensure SiYuan does not restore old tabs before Things opens its default view. */
  private async ensureCloseTabsOnStart(): Promise<boolean> {
    const siyuan = (window as any).siyuan;
    const fileTree = siyuan?.config?.fileTree;
    if (!fileTree) return false;
    if (fileTree.closeTabsOnStart === true && fileTree.tabStartupMode === 2) return true;

    const nextFileTree = {
      ...fileTree,
      closeTabsOnStart: true,
      tabStartupMode: 2,
    };
    const response: any = await fetchSyncPost("/api/setting/setFiletree", nextFileTree);
    if (response?.code !== 0) {
      console.error("[Things] Failed to update SiYuan startup behavior:", response);
      return false;
    }
    siyuan.config.fileTree = response.data || nextFileTree;
    return true;
  }

  private async verifyGitHubPackage(blob: Blob, release: GitHubRelease): Promise<void> {
    const asset = release.assets.find((item) => item.name === "package.zip");
    if (!asset || blob.size !== asset.size) {
      throw new Error("下载的 package.zip 大小与 GitHub Release 不一致");
    }
    const expected = expectedSha256(asset);
    if (!expected) return;
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
    const actual = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== expected) throw new Error("下载的 package.zip SHA-256 校验失败");
  }

  private async withUpdateTimeout<T>(
    label: string,
    timeoutMs: number,
    operation: (signal: AbortSignal) => Promise<T>,
    parentSignal?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    let timedOut = false;
    const abortFromParent = () => controller.abort();
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      return await operation(controller.signal);
    } catch (error) {
      if (timedOut) throw new Error(`${label}超时，请检查网络后重试`);
      if (parentSignal?.aborted) throw new Error("更新已取消");
      throw error;
    } finally {
      window.clearTimeout(timer);
      parentSignal?.removeEventListener("abort", abortFromParent);
    }
  }

  private rememberPendingGitHubUpdate(version: string): void {
    try {
      localStorage.setItem(GITHUB_UPDATE_PENDING_KEY, JSON.stringify({ version, startedAt: Date.now() }));
    } catch (error) {
      console.warn("[Things Update] Failed to persist pending update:", error);
    }
  }

  private clearPendingGitHubUpdate(): void {
    try {
      localStorage.removeItem(GITHUB_UPDATE_PENDING_KEY);
    } catch {
      // localStorage 不可用时不影响更新流程。
    }
  }

  private announceCompletedGitHubUpdate(): void {
    try {
      const raw = localStorage.getItem(GITHUB_UPDATE_PENDING_KEY);
      if (!raw) return;
      const pending = JSON.parse(raw) as { version?: string; startedAt?: number };
      const fresh = typeof pending.startedAt === "number" && Date.now() - pending.startedAt < 10 * 60 * 1000;
      if (pending.version === __PLUGIN_VERSION__ && fresh) {
        this.githubUpdateCompletionPending = true;
        this.githubUpdateResultTimer = window.setTimeout(() => {
          this.githubUpdateResultTimer = null;
          this.openGitHubUpdateResultDialog(__PLUGIN_VERSION__);
        }, 1200);
      } else if (!fresh) {
        this.clearPendingGitHubUpdate();
      }
    } catch {
      this.clearPendingGitHubUpdate();
    }
  }

  private startGitHubUpdateMonitor(
    version: string,
    report: GitHubUpdateReporter,
    onConfirmationTimeout: (message: string) => void,
  ): () => void {
    const host = window as typeof window & Record<string, any>;
    const existing = host[GITHUB_UPDATE_MONITOR_KEY];
    if (existing?.timer) window.clearInterval(existing.timer);
    if (existing?.expires) window.clearTimeout(existing.expires);

    const state: { timer?: number; expires?: number; done: boolean } = { done: false };
    const stop = () => {
      state.done = true;
      if (state.timer) window.clearInterval(state.timer);
      if (state.expires) window.clearTimeout(state.expires);
      if (host[GITHUB_UPDATE_MONITOR_KEY] === state) delete host[GITHUB_UPDATE_MONITOR_KEY];
    };
    const check = async () => {
      if (state.done) return;
      try {
        const response = await fetch(`/plugins/siyuan-things/plugin.json?t=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) return;
        const manifest = await response.json();
        if (manifest?.version !== version) return;
        state.done = true;
        stop();
        report({ phase: "success", message: `已成功更新到 v${version}`, percent: 100 });
      } catch {
        // 插件重载期间静态资源可能短暂不可用，下一轮继续检查。
      }
    };
    state.timer = window.setInterval(() => void check(), 800);
    state.expires = window.setTimeout(() => {
      stop();
      this.clearPendingGitHubUpdate();
      onConfirmationTimeout("安装结果确认超时，请重新打开设置查看版本");
    }, 3 * 60 * 1000);
    host[GITHUB_UPDATE_MONITOR_KEY] = state;
    return stop;
  }

  private async checkLatestGitHubUpdate(
    report?: GitHubUpdateReporter,
    parentSignal?: AbortSignal,
  ): Promise<PreparedGitHubUpdate | null> {
    report?.({ phase: "checking", message: "正在检查 GitHub 最新版本…", percent: 8 });
    const release = await this.withUpdateTimeout("版本检查", 35_000, (signal) => loadGitHubRelease({
      signal,
      inspect: (response, stage, url) => this.inspectGitHubResponse(response, stage, url),
      onFallback: () => report?.({ phase: 'checking', message: '正在通过 GitHub 官方备用通道检查更新…', percent: 10 }),
    }), parentSignal);
    const update = resolveGitHubUpdate(release, __PLUGIN_VERSION__);
    return update ? { release, update } : null;
  }

  private async performGitHubUpdate(
    report: GitHubUpdateReporter,
    prepared?: PreparedGitHubUpdate,
    parentSignal?: AbortSignal,
  ): Promise<void> {
    const resolved = prepared || await this.checkLatestGitHubUpdate(report, parentSignal);
    if (!resolved) {
      report({ phase: "latest", message: `当前已是最新版本 v${__PLUGIN_VERSION__}`, percent: 100 });
      return;
    }
    const { release, update } = resolved;

    this.githubUpdateCancelable = true;
    report({ phase: "downloading", message: `准备下载 v${update.version}…`, percent: 16 });
    const packageBlob = await this.withUpdateTimeout("安装包下载", 120_000, async (signal) => {
      const sources = [
        update.asset.url ? {
          name: "GitHub Assets API",
          url: update.asset.url,
          headers: {
            Accept: "application/octet-stream",
            "X-GitHub-Api-Version": "2022-11-28",
          },
        } : null,
        {
          name: "GitHub Release",
          url: update.asset.browser_download_url,
          headers: undefined,
        },
      ].filter(Boolean) as Array<{ name: string; url: string; headers?: Record<string, string> }>;
      let lastError: unknown;
      for (const source of sources) {
        try {
          report({ phase: "downloading", message: `正在连接 ${source.name}…`, percent: 16 });
          const packageResponse = await fetch(source.url, {
            cache: "no-store",
            headers: source.headers,
            signal,
          });
          await this.inspectGitHubResponse(packageResponse, source.name, source.url);
          return await readGitHubPackage(packageResponse, update.asset.size, ({ received, total, percent }) => {
            const receivedMB = (received / 1024 / 1024).toFixed(1);
            const totalMB = (total / 1024 / 1024).toFixed(1);
            report({
              phase: "downloading",
              message: `正在下载 v${update.version}：${percent}%（${receivedMB}/${totalMB} MB）`,
              percent: 16 + Math.round(percent * 0.58),
            });
          });
        } catch (error) {
          if (signal.aborted) throw error;
          lastError = error;
          console.warn(`[Things Update] ${source.name} download failed:`, error);
        }
      }
      const detail = lastError instanceof Error ? `：${lastError.message}` : "";
      throw new Error(`所有 GitHub 下载入口均不可用${detail}`);
    }, parentSignal);
    this.githubUpdateCancelable = false;
    report({ phase: "verifying", message: `下载完成，正在校验 v${update.version}…`, percent: 78 });
    await this.verifyGitHubPackage(packageBlob, release);

    report({ phase: "installing", message: `校验通过，正在安装 v${update.version}（已等待 0 秒）…`, percent: 88 });
    const form = new FormData();
    form.append("file", packageBlob, "package.zip");
    form.append("frontend", getFrontend());
    form.append("overwrite", "true");
    this.githubUpdateHandoffActive = true;
    this.rememberPendingGitHubUpdate(update.version);
    const stopMonitor = this.startGitHubUpdateMonitor(
      update.version,
      report,
      (message) => {
        this.githubUpdateHandoffActive = false;
        report({ phase: "error", message, percent: 100 });
      },
    );
    this.githubUpdateMonitorStop = stopMonitor;
    const installStartedAt = Date.now();
    const installTicker = window.setInterval(() => {
      const seconds = Math.max(1, Math.floor((Date.now() - installStartedAt) / 1000));
      report({ phase: "installing", message: `正在安装 v${update.version}（已等待 ${seconds} 秒）…`, percent: 90 });
    }, 1000);
    let installResponse: Response;
    try {
      installResponse = await this.withUpdateTimeout("安装", 120_000, (signal) => fetch("/api/bazaar/installLocalBazaarPackage", {
        method: "POST",
        body: form,
        signal,
      }), parentSignal);
    } catch (error) {
      this.githubUpdateHandoffActive = false;
      stopMonitor();
      if (this.githubUpdateMonitorStop === stopMonitor) this.githubUpdateMonitorStop = null;
      this.clearPendingGitHubUpdate();
      throw error;
    } finally {
      window.clearInterval(installTicker);
    }
    if (!installResponse.ok) {
      this.githubUpdateHandoffActive = false;
      stopMonitor();
      if (this.githubUpdateMonitorStop === stopMonitor) this.githubUpdateMonitorStop = null;
      this.clearPendingGitHubUpdate();
      throw new Error(`思源本地安装接口失败（HTTP ${installResponse.status}）`);
    }
    const result = await installResponse.json();
    if (result?.code !== 0) {
      this.githubUpdateHandoffActive = false;
      stopMonitor();
      if (this.githubUpdateMonitorStop === stopMonitor) this.githubUpdateMonitorStop = null;
      this.clearPendingGitHubUpdate();
      throw new Error(result?.msg || "思源未能安装 GitHub 更新包");
    }

    report({ phase: "installing", message: `v${update.version} 已安装，正在确认插件重载…`, percent: 96 });
  }

  private runGitHubUpdate(report: GitHubUpdateReporter, prepared?: PreparedGitHubUpdate): Promise<void> {
    if (this.githubUpdatePromise) return this.githubUpdatePromise;
    this.githubUpdateDiagnostics = [];
    void fetchSyncPost('/api/system/version', {}).then(result => {
      if (result?.code === 0 && typeof result.data === 'string') this.githubDiagnosticSiYuanVersion = result.data;
    }).catch(() => { /* Diagnostic metadata must not block updates. */ });
    this.githubUpdateAbortController = new AbortController();
    this.githubUpdateCancelable = true;
    this.githubUpdatePromise = this.performGitHubUpdate(
      report,
      prepared,
      this.githubUpdateAbortController.signal,
    )
      .finally(() => {
        this.githubUpdatePromise = null;
        this.githubUpdateAbortController = null;
        this.githubUpdateCancelable = false;
      });
    return this.githubUpdatePromise;
  }

  private async inspectGitHubResponse(response: Response, stage: string, url: string): Promise<void> {
    const diagnostic = await diagnoseGitHubResponse(response, stage, url);
    this.githubUpdateDiagnostics.push(diagnostic);
    if (!response.ok) {
      const reset = diagnostic.reset ? Number(diagnostic.reset) * 1000 : NaN;
      const retryAt = Number.isFinite(reset) && reset > Date.now() && reset < Date.now() + 7 * 86400000
        ? ` 可在 ${new Date(reset).toLocaleString()} 后重试。` : '';
      throw new Error(`${stage}失败（HTTP ${response.status}）：${diagnostic.reason}${retryAt}`);
    }
  }

  private formatUpdateDiagnostics(): string {
    return formatGitHubDiagnostics(__PLUGIN_VERSION__, this.githubDiagnosticSiYuanVersion,
      getFrontend(), this.githubUpdateDiagnostics);
  }

  private async copyUpdateDiagnostics(): Promise<void> {
    const text = this.formatUpdateDiagnostics();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const field = document.createElement('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;opacity:0;';
      field.readOnly = true;
      document.body.appendChild(field);
      field.select();
      try {
        if (!document.execCommand('copy')) throw new Error('复制失败，请展开排查信息后手动复制。');
      } finally { field.remove(); }
    }
    showMessage('排查信息已复制，可直接发给我。', 3500);
  }

  private cancelGitHubUpdate(): void {
    if (this.githubUpdateCancelable) this.githubUpdateAbortController?.abort();
  }

  private destroyGitHubUpdateDialog(dialog: Dialog): void {
    this.githubUpdateDialogs.delete(dialog);
    dialog.destroy();
  }

  private destroyGitHubUpdateDialogs(): void {
    const dialogs = Array.from(this.githubUpdateDialogs);
    this.githubUpdateDialogs.clear();
    dialogs.forEach((dialog) => dialog.destroy());
  }

  /** Replace any tab surviving the plugin reload with a tab owned by this instance. */
  private reopenThingsTabAfterUpdate(dialog: Dialog): void {
    const hasLiveTab = this.hasLiveThingsTab();
    const view = hasLiveTab ? this.currentThingsView : this.getConfiguredThingsView();
    const viewId = hasLiveTab ? this.currentThingsViewId : undefined;
    this.githubUpdateHandoffActive = false;
    this.githubUpdateCompletionPending = false;
    this.clearPendingGitHubUpdate();
    this.destroyGitHubUpdateDialog(dialog);
    this.closeThingsTabs();

    let attempts = 0;
    const reopen = () => {
      const staleHeads = this.findExistingThingsTabHeads();
      if (staleHeads.length > 0 && attempts < 10) {
        attempts += 1;
        this.closeThingsTabs();
        window.setTimeout(reopen, 60);
        return;
      }
      if (staleHeads.length > 0) {
        showMessage("旧 Things 标签页未能自动关闭，请手动关闭后从侧边栏重新打开");
        return;
      }
      this.thingsApp = null;
      this.thingsTab = null;
      this.thingsTabElement = null;
      if (this.unloaded) {
        this.reopenThingsTabThroughCurrentPlugin(view, viewId);
      } else {
        void this.openThingsTab(view, viewId);
      }
    };
    window.setTimeout(reopen, 60);
  }

  private reopenThingsTabThroughCurrentPlugin(view: ViewType, viewId?: string, attempt = 0): void {
    const dock = Array.from(document.querySelectorAll<HTMLElement>(".dock__item")).find((item) => {
      const type = item.dataset.type || "";
      return type === "things_nav" || type.endsWith("things_nav");
    });
    const dockOpened = dock ? this.openThingsDock() : false;
    if ((!dock || !dockOpened) && attempt < 20) {
      window.setTimeout(() => this.reopenThingsTabThroughCurrentPlugin(view, viewId, attempt + 1), 100);
      return;
    }
    if (!dock) {
      showMessage("Things 新版本尚未加载，请从插件列表重新启用后再打开");
      return;
    }
    window.dispatchEvent(new CustomEvent("things-navigate", { detail: { view, viewId, openDock: true } }));
  }

  private openGitHubUpdateResultDialog(version: string): void {
    let dialog!: Dialog;
    dialog = new Dialog({
      title: "",
      content: `
        ${GITHUB_UPDATE_CARD_STYLE}
        <div class="things-update-card things-update-card--result">
          <div class="things-update-card__title">Things 已更新到 v${version}</div>
          <div class="things-update-card__detail">重新打开 Things 后即可使用新版本。</div>
          <div class="things-update-card__progress-row">
            <div class="things-update-card__progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100">
              <div class="things-update-card__progress-value" style="width: 100%"></div>
            </div>
            <div class="things-update-card__status">已完成</div>
          </div>
          <div class="things-update-card__actions">
            <button type="button" class="things-update-card__button is-primary" data-action="confirm">重新打开 Things</button>
          </div>
        </div>`,
      width: "424px",
      destroyCallback: () => this.githubUpdateDialogs.delete(dialog),
    });
    this.githubUpdateDialogs.add(dialog);
    dialog.element.classList.add("things-update-dialog");
    dialog.element.querySelector('[data-action="confirm"]')?.addEventListener("click", () => {
      this.reopenThingsTabAfterUpdate(dialog);
    });
  }

  private openGitHubUpdateDialog(prepared?: PreparedGitHubUpdate, confirmFirst = false): void {
    let running = false;
    let finished = false;
    let dialog!: Dialog;
    dialog = new Dialog({
      title: "",
      content: `
        ${GITHUB_UPDATE_CARD_STYLE}
        <div class="things-update-card">
          <div class="things-update-card__title"></div>
          <div class="things-update-card__detail"></div>
          <div class="things-update-card__progress-row">
            <div class="things-update-card__progress" role="progressbar" aria-valuemin="0" aria-valuemax="100">
              <div class="things-update-card__progress-value"></div>
            </div>
            <div class="things-update-card__status"></div>
          </div>
          <div class="things-update-card__actions"></div>
        </div>`,
      width: "424px",
      destroyCallback: () => {
        this.githubUpdateDialogs.delete(dialog);
        if (running && !finished) this.cancelGitHubUpdate();
      },
    });
    this.githubUpdateDialogs.add(dialog);
    dialog.element.classList.add("things-update-dialog");

    const card = dialog.element.querySelector(".things-update-card") as HTMLElement;
    const title = card.querySelector(".things-update-card__title") as HTMLElement;
    const detail = card.querySelector(".things-update-card__detail") as HTMLElement;
    const progressRow = card.querySelector(".things-update-card__progress-row") as HTMLElement;
    const progress = card.querySelector(".things-update-card__progress") as HTMLElement;
    const progressValue = card.querySelector(".things-update-card__progress-value") as HTMLElement;
    const statusText = card.querySelector(".things-update-card__status") as HTMLElement;
    const actions = card.querySelector(".things-update-card__actions") as HTMLElement;
    const nativeClose = dialog.element.querySelector(".b3-dialog__close") as HTMLElement | null;

    const setActions = (items: Array<{
      label: string;
      primary?: boolean;
      danger?: boolean;
      action: () => void;
    }>) => {
      actions.replaceChildren();
      for (const item of items) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "things-update-card__button";
        button.classList.toggle("is-primary", Boolean(item.primary));
        button.classList.toggle("is-danger", Boolean(item.danger));
        button.textContent = item.label;
        button.addEventListener("click", item.action);
        actions.appendChild(button);
      }
    };

    const renderFailure = (message: string, cancelled = false) => {
      running = false;
      title.textContent = cancelled ? "更新已取消" : "更新失败";
      detail.textContent = message;
      progressRow.style.display = "";
      progress.classList.remove("is-indeterminate");
      progress.classList.add("is-error");
      progressValue.style.width = "100%";
      progress.setAttribute("aria-valuenow", "100");
      statusText.textContent = cancelled ? "已取消" : "失败";
      if (nativeClose) nativeClose.style.visibility = "";
      setActions([
        { label: "关闭", action: () => dialog.destroy() },
        ...(!cancelled ? [{ label: '复制排查信息', action: () => {
          void this.copyUpdateDiagnostics().catch(error => showMessage((error as Error).message, 5000, 'error'));
        } }] : []),
        { label: "重试", primary: true, action: () => void startUpdate() },
      ]);
      let diagnostics = card.querySelector('.things-update-card__diagnostics') as HTMLDetailsElement | null;
      if (!diagnostics) {
        diagnostics = document.createElement('details');
        diagnostics.className = 'things-update-card__diagnostics';
        const summary = document.createElement('summary');
        summary.textContent = '排查信息';
        const field = document.createElement('textarea');
        field.readOnly = true;
        field.setAttribute('aria-label', 'GitHub 更新排查信息');
        diagnostics.append(summary, field);
        actions.before(diagnostics);
      }
      diagnostics.hidden = cancelled;
      diagnostics.querySelector('textarea')!.value = this.formatUpdateDiagnostics();
    };

    const renderStatus = (status: GitHubUpdateStatus) => {
      if (status.phase === "success" && !dialog.element.isConnected) {
        return;
      }
      const titles: Record<GitHubUpdatePhase, string> = {
        checking: "正在检查更新",
        downloading: "正在下载更新",
        verifying: "正在校验更新",
        installing: "正在安装更新",
        success: "Things 更新完成",
        latest: "当前已是最新版本",
        error: "更新失败",
      };
      const details: Record<GitHubUpdatePhase, string> = {
        checking: "正在从 GitHub 获取最新版本信息。",
        downloading: "下载完成后将自动校验并安装更新包。",
        verifying: "正在确认更新包完整且未被篡改。",
        installing: "安装完成后，请关闭当前 Things 标签页并重新打开。",
        success: "点击下方按钮关闭旧标签页，并使用新版本重新打开 Things。",
        latest: status.message,
        error: status.message,
      };
      const downloadPercent = status.message.match(/：(\d+)%/)?.[1];
      const waitedSeconds = status.message.match(/已等待\s*(\d+)\s*秒/)?.[1];
      const phaseText: Record<GitHubUpdatePhase, string> = {
        checking: "正在检查…",
        downloading: downloadPercent ? `${downloadPercent}%` : "正在连接…",
        verifying: "正在校验…",
        installing: waitedSeconds ? `已等待 ${waitedSeconds} 秒` : "正在安装…",
        success: "已完成",
        latest: "已是最新",
        error: "失败",
      };
      title.textContent = titles[status.phase];
      detail.textContent = details[status.phase];
      statusText.textContent = phaseText[status.phase];
      progressRow.style.display = "";
      progress.classList.toggle("is-indeterminate", status.phase === "installing");
      progress.classList.toggle("is-error", status.phase === "error");
      progressValue.style.width = `${status.percent}%`;
      progress.setAttribute("aria-valuenow", String(status.percent));
      if (nativeClose) nativeClose.style.visibility = status.phase === "installing" ? "hidden" : "";
      if (status.phase === "checking" || status.phase === "downloading") {
        setActions([{ label: "取消", action: () => this.cancelGitHubUpdate() }]);
      } else if (status.phase === "success") {
        running = false;
        finished = true;
        setActions([{
          label: "重新打开 Things",
          primary: true,
          action: () => this.reopenThingsTabAfterUpdate(dialog),
        }]);
      } else if (status.phase === "latest") {
        running = false;
        finished = true;
        setActions([{ label: "确定", primary: true, action: () => dialog.destroy() }]);
      } else if (status.phase === "error") {
        renderFailure(status.message);
      } else {
        setActions([]);
      }
    };

    const startUpdate = async () => {
      if (running) return;
      const diagnostics = card.querySelector('.things-update-card__diagnostics') as HTMLElement | null;
      if (diagnostics) diagnostics.hidden = true;
      running = true;
      finished = false;
      progress.className = "things-update-card__progress";
      setActions([]);
      try {
        await this.runGitHubUpdate(renderStatus, prepared);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[Things Update] GitHub update failed:", error);
        renderFailure(message, message === "更新已取消");
      }
    };

    if (confirmFirst && prepared) {
      const { version } = prepared.update;
      title.textContent = `发现 Things v${version}`;
      detail.textContent = `当前版本为 v${__PLUGIN_VERSION__}，是否立即从 GitHub 更新？`;
      progressRow.style.display = "none";
      setActions([
        { label: "稍后", action: () => dialog.destroy() },
        {
          label: "立即更新",
          primary: true,
          action: () => {
            progressRow.style.display = "";
            void startUpdate();
          },
        },
      ]);
    } else {
      void startUpdate();
    }
  }

  private async checkGitHubUpdateOnStartup(): Promise<void> {
    try {
      const prepared = await this.checkLatestGitHubUpdate();
      if (prepared) this.openGitHubUpdateDialog(prepared, true);
    } catch (error) {
      // 启动检查失败不打扰用户，手动检查时会在更新卡片中显示详细原因。
      console.warn("[Things Update] Startup update check failed:", error);
    }
  }

  async onload() {
    this.unloaded = false;
    const frontend = getFrontend();
    configureAccountAI(frontend);
    this.isMobileFrontend = frontend === "mobile" || frontend === "browser-mobile";
    console.log("[Things] Loading plugin...");
    this.announceCompletedGitHubUpdate();

    this.store = new StoreManager(this);

    // 提醒通知服务：开始/截止时刻到点后消息+系统通知（每 30s 轮询，已提醒不重复）
    this.reminderService = new ReminderService(this, this.store);

    this.addIcons(ICON_SPRITE);

    // 不注册 addTopBar：思源会将带顶栏按钮的插件强制显示为
    // “插件名 → 钉住 / 设置 / 打开”的二级菜单。Things 通过左侧 Dock
    // 进入任务管理；在插件菜单中点击 Things 时应直接调用 openSetting()。
    this.observePluginMenuIcon();

    const pluginInstance = this;

    // 注册自定义标签页类型
    if (!this.isMobileFrontend) this.addTab({
      type: TAB_TYPE,
      init() {
        const view = this.data.view || "today";
        const viewId = this.data.viewId;
        console.log("[Things] Tab init:", view, viewId);

        const container = document.createElement("div");
        container.style.height = "100%";
        container.style.overflow = "hidden";
        if (this.element instanceof HTMLElement) this.element.style.overflow = "hidden";
        this.element.appendChild(container);

        // 挂载 App 外壳：rail + sidebar + main + AI 面板
        const app = new App({
          target: container,
          props: {
            view: view,
            viewId: viewId,
            searchQuery: this.data.searchQuery || "",
            store: pluginInstance.store,
            plugin: pluginInstance,
            aiEnabled: pluginInstance.settingUtils?.get("aiEnabled") !== false,
          },
        });

        (this.element as any).__thingsApp = app;
        (this.element as any).__thingsView = { view, viewId, searchQuery: this.data.searchQuery || '' };
        pluginInstance.markThingsTab((this as any).parent, this.element as HTMLElement, app);
        pluginInstance.thingsApp = app;
        pluginInstance.currentThingsView = view as ViewType;
        pluginInstance.currentThingsViewId = viewId || undefined;
        // this.parent 是实际的 Tab 实例（拥有 updateTitle, headElement 等方法）
        if ((this as any).parent) {
          pluginInstance.thingsTab = (this as any).parent;
          pluginInstance.markThingsTab(pluginInstance.thingsTab, this.element as HTMLElement, app);
          console.log("[Things] Tab captured via parent:", !!pluginInstance.thingsTab);
        }
      },
      destroy() {
        const app = (this.element as any).__thingsApp;
        if (app) {
          app.$destroy();
          (this.element as any).__thingsApp = null;
        }
        // 只有当前标签页（或当前挂载的应用）被销毁时才清空引用。
        // parent 尚未捕获时也要清理，避免残留的应用引用被误判为可复用。
        const tab = (this as any).parent;
        if (pluginInstance.thingsApp === app || pluginInstance.thingsTab === tab) {
          pluginInstance.thingsApp = null;
          pluginInstance.thingsTab = null;
          if (pluginInstance.thingsTabElement === this.element) {
            pluginInstance.thingsTabElement = null;
          }
        }
      },
    });

    // 注册左侧面板（停靠栏展开后显示导航面板，保持原样）
    const dockRegistration = this.addDock({
      config: {
        position: "LeftTop",
        size: { width: 232, height: 0 },
        icon: "iconThings",
        title: `Things v${__PLUGIN_VERSION__}`,
        hotkey: "⌥⌘T",
      },
      data: {},
      type: "things_nav",
      init(dock?: { type?: string; element: Element }) {
        // Newer SDKs bind the dock as `this`; retain older explicit-argument hosts too.
        const model = dock ?? this;
        const element = model.element;
        if (!(element instanceof HTMLElement)) return;
        console.log("[Things] Dock init");
        pluginInstance.thingsDockType = model.type || pluginInstance.thingsDockType;
        pluginInstance.dockElement = element;
        element.classList.add("things-dock-surface");
        if (pluginInstance.isMobileFrontend) {
          element.classList.add("things-dock-surface--mobile");
          element.replaceChildren();
          pluginInstance.mobileApp?.$destroy?.();
          pluginInstance.mobileApp = new MobileApp({
            target: element,
            props: { store: pluginInstance.store, version: __PLUGIN_VERSION__, plugin: pluginInstance },
          });
        } else {
          pluginInstance.renderDock(element);
          // 插件因同步结果重载时，等布局稳定后走同一套有限重试，不在 init 内抢占布局。
          pluginInstance.scheduleDockRestoreAfterSync();
        }
      },
      destroy: () => {
        this.mobileApp?.$destroy?.();
        this.mobileApp = null;
        this.dockElement = null;
      }
    });
    this.thingsDockType = (dockRegistration.model as any)?.type || this.thingsDockType;
    if (!this.isMobileFrontend) {
      document.addEventListener("click", this.handleThingsDockButtonClick, true);
      document.addEventListener("mousedown", this.handleDockResizeStart, true);
      document.addEventListener("click", this.handleThingsTabClick, true);
      this.eventBus.on('switch-protyle', this.handleDocumentTabSwitch);
    }

    // 注册命令
    this.addCommand({
      langKey: "quickAddTask",
      hotkey: "⇧⌘N",
      callback: () => {
        this.quickAddTask();
      },
    });

    this.eventBus.on("click-blockicon", this.boundBlockIconEvent);
    this.eventBus.on("sync-start", this.handleSyncStart);
    this.eventBus.on("sync-end", this.handleSyncEnd);
    this.eventBus.on("sync-fail", this.handleSyncEnd);

    // 面板级导航（如项目删除后跳回收件箱）：移动端由 MobileApp.svelte 监听，桌面端由外壳接管
    if (!this.isMobileFrontend) {
      window.addEventListener("things-navigate", this.handleThingsNavigate);
    }

    // 项目/区域/标签变更 → 仅在结构性字段变化时局部刷新对应侧栏分组（忽略折叠态/备注更新与落盘确认事件）
    const refreshDock = (section: 'projects' | 'areas' | 'tags') => (event: StoreEvent) => {
      if (event.type === 'add' || event.type === 'update' || event.type === 'delete') return;
      if (this.isMobileFrontend) {
        this.mobileApp?.refresh?.();
      } else if (this.dockElement) {
        this.refreshDockSections(this.dockElement, new Set([section]));
      }
    };
    this.unsubDockRefresh = [
      this.store.projects.on(refreshDock('projects')),
      this.store.areas.on(refreshDock('areas')),
      this.store.tags.on(refreshDock('tags')),
    ];

    this.settingUtils = new SettingUtils({
      plugin: this,
      name: STORAGE_NAME,
    });

    // 添加设置项
    this.settingUtils.addItem({
      key: "defaultView",
      value: "none",
      type: "select",
      title: "启动时默认显示",
      description: "每次打开思源时默认显示的视图；选「不打开」则不干预思源的启动逻辑（自动恢复上次打开的文档）",
      options: {
        none: "不打开（跟随思源默认）",
        inbox: "收件箱",
        today: "今天",
        upcoming: "计划",
        anytime: "随时",
        someday: "某天",
        log: "日志",
      },
    });

    this.settingUtils.addItem({
      key: "tabFollowsSidebar",
      value: true,
      type: "checkbox",
      title: "标签页联动侧边栏",
      description: "点击标签时切换对应侧栏；点击文档树图标时返回最近文档。Things 图标始终返回已有页面，无标签时打开「今天」。",
    });

    this.settingUtils.addItem({
      key: "githubAutoUpdate",
      value: false,
      type: "checkbox",
      title: "从 GitHub 自动更新",
      description: "启动时检查 Things 官方 GitHub 仓库，发现新正式版后先询问，确认后再下载、校验并安装。",
    });

    // AI 服务配置
    this.settingUtils.addItem({
      key: "aiEnabled",
      value: true,
      type: "checkbox",
      title: "启用 AI 功能",
      description: "关闭后隐藏 AI 面板和所有 AI 入口，已有 AI 配置会保留",
    });

    this.settingUtils.addItem({
      key: "aiMode",
      value: "siyuan",
      type: "select",
      title: "AI 服务来源",
      description: "选择复用思源内置 AI 设置，或自定义 API 配置",
      options: {
        chatgpt: "ChatGPT 账号授权",
        codex: "Codex 本机登录",
        siyuan: "复用思源设置",
        custom: "自定义 AI 设置",
      },
    });

    this.settingUtils.addItem({
      key: "aiApiEndpoint",
      value: "https://api.openai.com/v1/chat/completions",
      type: "textinput",
      title: "AI API 端点",
      description: "OpenAI 兼容的 API 端点地址（仅在「自定义 AI 设置」时生效）",
    });

    this.settingUtils.addItem({
      key: "aiApiKey",
      value: "",
      type: "textinput",
      title: "AI API Key",
      description: "AI 服务的 API 密钥（仅在「自定义 AI 设置」时生效）",
    });

    this.settingUtils.addItem({
      key: "aiModel",
      value: "gpt-4o-mini",
      type: "textinput",
      title: "AI 模型",
      description: "使用的 AI 模型名称（仅在「自定义 AI 设置」时生效）",
    });

    // 监听任务变化，自动更新侧边栏计数
    for (const [key, value] of Object.entries({ aiProvider: 'custom', aiAccountProvider: 'chatgpt', aiAccountModel: '', aiReasoningEffort: '' })) {
      this.settingUtils.addItem({ key, value, type: 'textinput', title: key, description: '' });
    }

    this.unsubTaskChange = this.store.tasks.on((event: StoreEvent) => {
      if (event.type === 'add' || event.type === 'update' || event.type === 'delete') return;
      if (this.isMobileFrontend) {
        this.mobileApp?.refresh?.();
      } else if (this.dockElement) {
        this.updateCounts(this.dockElement);
      }
    });

    console.log("[Things] Plugin loaded");
  }

  onLayoutReady() {
    // Register recovery before the first read, including failed cold starts.
    if (!this.storageRefreshListening) {
      window.addEventListener('focus', this.handleStorageFocus);
      document.addEventListener('visibilitychange', this.handleStorageFocus);
      this.storageRefreshListening = true;
    }
    if (this.storageRefreshTimer === null) {
      // 焦点切换、可见性恢复与 sync-end 已触发即时刷新；后台兜底轮询放宽至 60s，减少空闲期读库与写锁争用
      this.storageRefreshTimer = window.setInterval(() => void this.handleStorageFocus(), 60000);
    }
    if (!this.kernelChangeListening && this.kernel?.rpc?.bind) {
      this.kernel.rpc.bind('things:external-change', this.handleKernelExternalChange);
      this.kernelChangeListening = true;
    }
    // SiYuan waits for layout callbacks before mounting plugin docks. Let it
    // render the entry immediately while network-backed data loads separately.
    if (!this.startupTask && !this.unloaded) {
      this.startupTask = this.loadStartupData().catch((error) => {
        if (!this.unloaded) showMessage(`Things 启动失败：${(error as Error).message}`, 10000, 'error');
      }).finally(() => { this.startupTask = null; });
    }
  }

  private async loadStartupData(): Promise<void> {
    const startedAt = Date.now();
    try { await this.refreshStorage(); }
    catch (error) {
      if (this.unloaded) return;
      showMessage(`Things 数据加载失败：${(error as Error).message}。可在设置中重新加载数据。`, 10000, 'error');
      this.storageRefreshWarningShown = true;
      return;
    }
    if (this.unloaded) return;
    console.log("[Things] Data loaded, tasks:", this.store.tasks.count, "elapsedMs:", Date.now() - startedAt);

    if (!this.isMobileFrontend && this.dockElement) {
      this.updateCounts(this.dockElement);
    }
    if (!this.isMobileFrontend) this.scheduleDockRestoreAfterSync();
    if (!this.isMobileFrontend && !this.githubUpdateCompletionPending && this.settingUtils.get("githubAutoUpdate") === true) {
      this.startupUpdateTimer = window.setTimeout(() => {
        this.startupUpdateTimer = null;
        if (!this.unloaded) void this.checkGitHubUpdateOnStartup();
      }, 1200);
    }

    // A completed update owns the next navigation decision. Keep the workspace
    // free of stale or auto-restored Things tabs until the user confirms the
    // result card, then reopen through the new plugin instance.
    if (this.githubUpdateCompletionPending) {
      console.log("[Things Update] Waiting for completion confirmation before reopening Things");
      return;
    }

    {
      // 获取默认视图设置
      const defaultView = this.settingUtils.get("defaultView") || "today";

      // 选了"不打开" → 不干预思源启动逻辑（不打开 Things 标签页）
      if (defaultView === "none") {
        console.log("[Things] defaultView=none，跳过启动时打开");
        return;
      }

      // 移动端没有公开 API 可以在启动时强制展示插件 Dock 或自定义页；
      // 保持当前文档不变，等待用户从 Things 一级导航进入任务页。
      if (this.isMobileFrontend) {
        return;
      }

      // A concrete startup view requires SiYuan not to restore arbitrary old
      // tabs. Keep the global setting in sync and use one creation path only.
      await this.ensureCloseTabsOnStart();
      if (this.unloaded) return;
      setTimeout(() => {
        if (this.unloaded) return;
        this.openThingsTab(defaultView as ViewType);
        if (this.dockElement) this.setActive(this.dockElement, defaultView as ViewType);
      }, 300);
    }
  }

  async onunload() {
    console.log("[Things] Plugin unloaded");
    this.unloaded = true;
    this.activeRenameCleanup?.();
    this.activeRenameCleanup = null;
    if (this.startupUpdateTimer !== null) {
      window.clearTimeout(this.startupUpdateTimer);
      this.startupUpdateTimer = null;
    }
    this.pendingExternalEntities.clear();
    this.closeCreateCard(true);
    this.closeTagPalette(true);
    this.cancelDockNavigation();
    this.sidebarFollowRevision++;
    for (const dispose of this.accountSettingsDisposers) dispose();
    this.accountSettingsDisposers.clear();
    closeAccountAI();
    this.releaseThingsNavigation();
    window.removeEventListener('focus', this.handleStorageFocus);
    document.removeEventListener('visibilitychange', this.handleStorageFocus);
    this.storageRefreshListening = false;
    if (this.storageRefreshTimer !== null) window.clearInterval(this.storageRefreshTimer);
    this.storageRefreshTimer = null;
    if (this.kernelChangeRetryTimer !== null) window.clearTimeout(this.kernelChangeRetryTimer);
    this.kernelChangeRetryTimer = null;
    if (this.kernelChangeListening && this.kernel?.rpc?.unbind) {
      this.kernel.rpc.unbind('things:external-change', this.handleKernelExternalChange);
      this.kernelChangeListening = false;
    }
    const preserveUpdateHandoff = this.githubUpdateHandoffActive && this.githubUpdateDialogs.size > 0;
    if (preserveUpdateHandoff) {
      // The initiating instance owns the visible update flow until the new
      // version is loaded. Avoid a second result dialog from the new instance.
      this.clearPendingGitHubUpdate();
    } else {
      this.githubUpdateMonitorStop?.();
      this.githubUpdateMonitorStop = null;
      if (this.githubUpdateResultTimer !== null) {
        window.clearTimeout(this.githubUpdateResultTimer);
        this.githubUpdateResultTimer = null;
      }
      // SiYuan removes the plugin stylesheet immediately after onunload. Normal
      // dialogs must go with the instance; an active update dialog is preserved
      // above because it carries its own scoped handoff styles.
      this.destroyGitHubUpdateDialogs();
    }
    if (this.isMobileFrontend) {
      this.closeMobileTaskPage();
      this.mobileApp?.$destroy?.();
      this.mobileApp = null;
    } else {
      this.closeThingsTabs();
    }
    this.pluginMenuObserver?.disconnect();
    this.pluginMenuObserver = null;
    document.removeEventListener("click", this.handleThingsDockButtonClick, true);
    document.removeEventListener("mousedown", this.handleDockResizeStart, true);
    document.removeEventListener("click", this.handleThingsTabClick, true);
    this.eventBus.off('switch-protyle', this.handleDocumentTabSwitch);
    this.eventBus.off("click-blockicon", this.boundBlockIconEvent);
    window.removeEventListener("things-navigate", this.handleThingsNavigate);
    this.eventBus.off("sync-start", this.handleSyncStart);
    this.eventBus.off("sync-end", this.handleSyncEnd);
    this.eventBus.off("sync-fail", this.handleSyncEnd);
    // 不清除带有效期的恢复意图：同步结果导致插件重载时由新实例接手。
    this.cancelDockRestoreTimers();

    // 停止提醒服务
    this.reminderService?.stop();

    // 取消 store 监听
    if (this.unsubTaskChange) {
      this.unsubTaskChange();
      this.unsubTaskChange = null;
    }
    for (const unsub of this.unsubDockRefresh) unsub();
    this.unsubDockRefresh = [];

  }

  /**
   * 思源会把“无顶栏按钮但提供设置”的插件直接列入插件菜单，但图标固定为齿轮。
   * 菜单没有开放自定义图标参数，因此在菜单节点生成后仅替换 Things 自身的图标。
   */
  private observePluginMenuIcon(): void {
    this.pluginMenuObserver?.disconnect();
    const selector = `.b3-menu__item[data-id="${this.name}"]`;

    const applyIcon = (root: ParentNode) => {
      const items = root instanceof HTMLElement && root.matches(selector)
        ? [root]
        : Array.from(root.querySelectorAll<HTMLElement>(selector));
      items.forEach((item) => {
        const label = item.querySelector<HTMLElement>(":scope > .b3-menu__label")?.textContent?.trim();
        if (label !== this.displayName.trim()) return;

        const use = item.querySelector<SVGUseElement>(":scope > .b3-menu__icon use");
        if (!use) return;
        use.setAttribute("href", "#iconThings");
        use.setAttribute("xlink:href", "#iconThings");
      });
    };

    applyIcon(document);
    this.pluginMenuObserver = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLElement) applyIcon(node);
        });
      });
    });
    this.pluginMenuObserver.observe(document.body, { childList: true, subtree: true });
  }

  private getThingsDockButton(): HTMLElement | null {
    return Array.from(document.querySelectorAll<HTMLElement>(".dock__item")).find((item) => {
      const type = item.dataset.type || "";
      return type === this.thingsDockType || type === "things_nav" || type.endsWith("things_nav");
    }) || null;
  }

  /** Dock 布局属于全局 SiYuan 运行时，不在插件 App 实例上。 */
  private getRuntimeLayout(): any {
    return (window as any).siyuan?.layout || (this.app as any)?.layout;
  }

  /** 查找实际承载指定模型的 Dock，兼容用户把内置 Dock 移到右侧。 */
  private findDockModel(matches: (type: string) => boolean): { dock: any; type: string } | null {
    const layout = this.getRuntimeLayout();
    const docks = [layout?.leftDock, layout?.rightDock, layout?.bottomDock].filter(Boolean);
    for (const dock of docks) {
      const type = Object.keys(dock.data || {}).find(matches);
      if (type) return { dock, type };
    }
    return null;
  }

  private isThingsDockOpen(): boolean {
    const button = this.getThingsDockButton();
    if (!button?.classList.contains("dock__item--active")) return false;

    // 同步期间可能只保留按钮的 active class，却先把左侧布局宽度清零。
    // 此时视觉上已经收缩，不能仅凭按钮状态误判为仍处于展开状态。
    const dock = this.findDockModel(type => type === this.thingsDockType || type === 'things_nav' || type === `${this.name}things_nav`)?.dock;
    const layoutElement = dock?.layout?.element as HTMLElement | undefined;
    if (!layoutElement?.isConnected || layoutElement.classList.contains("fn__none")) return false;
    const isBottom = dock === this.getRuntimeLayout()?.bottomDock;
    if (isBottom ? layoutElement.clientHeight <= 1 : layoutElement.clientWidth <= 1) return false;
    if (dock?.pin === false && layoutElement.style.opacity === "0") return false;
    return true;
  }

  /** 激活 Things Dock；同步恢复时才强制恢复浮动 Dock 的可见性。 */
  private openThingsDock(forceRestoreVisibility = false): boolean {
    const button = this.getThingsDockButton();
    if (!button) return false;
    const found = this.findDockModel((type) =>
      type === this.thingsDockType || type === "things_nav" || type.endsWith("things_nav") || type.includes(this.name)
    );
    if (!found) return false;
    try {
      // 同步后恢复只改运行时布局，不把同步过程中的瞬态状态写回 uiLayout。
      const shouldSaveLayout = !this.hasDockRestoreIntent();
      found.dock.toggleModel(found.type, true, false, false, shouldSaveLayout);
      if (forceRestoreVisibility) found.dock.showDock(true);
      return this.isThingsDockOpen();
    } catch (error) {
      console.warn("[Things] Failed to restore dock after sync:", error);
      return false;
    }
  }

  private restoreThingsDockIfNeeded(): boolean {
    if (this.syncInProgress || !this.hasDockRestoreIntent()) return false;
    const restored = this.isThingsDockOpen() || this.openThingsDock(true);
    if (restored && this.dockElement) {
      this.setActive(this.dockElement, this.currentThingsView, this.currentThingsViewId);
    }
    return restored;
  }

  private setDockRestoreIntent(ttl: number) {
    sessionStorage.setItem(SYNC_DOCK_RESTORE_KEY, createDockRestoreIntent(Date.now(), ttl));
  }

  private hasDockRestoreIntent(): boolean {
    const raw = sessionStorage.getItem(SYNC_DOCK_RESTORE_KEY);
    const valid = isDockRestoreIntentValid(raw, Date.now());
    if (!valid && raw) sessionStorage.removeItem(SYNC_DOCK_RESTORE_KEY);
    return valid;
  }

  private cancelDockRestoreTimers() {
    this.dockRestoreRevision += 1;
    this.dockRestoreTimers.forEach((timer) => window.clearTimeout(timer));
    this.dockRestoreTimers = [];
  }

  private clearDockRestoreIntent() {
    sessionStorage.removeItem(SYNC_DOCK_RESTORE_KEY);
    this.cancelDockRestoreTimers();
  }

  /** 同步结束且布局稳定后最多尝试三次；同步过程中绝不操作 Dock。 */
  private scheduleDockRestoreAfterSync() {
    this.cancelDockRestoreTimers();
    if (this.syncInProgress || !this.hasDockRestoreIntent()) return;

    const revision = this.dockRestoreRevision;
    this.dockRestoreTimers = DOCK_RESTORE_RETRY_DELAYS.map((delay, index) => window.setTimeout(() => {
      if (revision !== this.dockRestoreRevision || this.syncInProgress || !this.hasDockRestoreIntent()) return;
      if (this.restoreThingsDockIfNeeded()) {
        this.clearDockRestoreIntent();
        return;
      }
      if (index === DOCK_RESTORE_RETRY_DELAYS.length - 1) {
        this.clearDockRestoreIntent();
      }
    }, delay));
  }

  /**
   * 渲染停靠栏
   */
  private renderDock(element: HTMLElement) {
    // 主导航按语义分组（组间以空行分隔，不用分割线）：
    // 快速查找 | 收件箱 | 今天、计划、随时、某天 | 日志
    const navGroups: { view: ViewType; icon: string; label: string }[][] = [
      [{ view: "search" as ViewType, icon: "iconThingsSearch", label: "快速查找" }],
      [{ view: "inbox" as ViewType, icon: "iconThingsInbox", label: "收件箱" }],
      [
        { view: "today" as ViewType, icon: "iconThingsToday", label: "今天" },
        { view: "upcoming" as ViewType, icon: "iconThingsCalendar", label: "计划" },
        { view: "anytime" as ViewType, icon: "iconThingsAnytime", label: "随时" },
        { view: "someday" as ViewType, icon: "iconThingsSomeday", label: "某天" },
      ],
      [{ view: "log" as ViewType, icon: "iconThingsLog", label: "日志" }],
    ];

    let html = `<div class="things-nav"><div class="things-nav__scroll">`;

    // 主要导航（分组渲染）
    for (const group of navGroups) {
      html += `<div class="things-nav__group">`;
      for (const item of group) {
        html += `
          <div class="things-nav__item" data-view="${item.view}">
            <svg class="things-nav__icon"><use xlink:href="#${item.icon}"></use></svg>
            <span class="things-nav__label">${item.label}</span>
            <span class="things-nav__count" data-count="${item.view}"></span>
          </div>
        `;
      }
      html += `</div>`;
    }

    // 项目（整行可点 = 全部项目总览）
    html += `
      <div class="things-nav__section">
        <div class="things-nav__header" data-view="projects" title="查看全部项目">
          <span class="things-nav__header-label">
            <svg class="things-nav__icon"><use xlink:href="#iconThingsProject"></use></svg>项目
          </span>
          <button type="button" class="things-nav__add" data-add="project" title="新建项目" aria-label="新建项目">
            <svg><use xlink:href="#iconThingsAdd"></use></svg>
          </button>
        </div>
        <div id="things-projects"></div>
      </div>
    `;

    // 区域（整行可点 = 全部区域总览）
    html += `
      <div class="things-nav__section">
        <div class="things-nav__header" data-view="areas" title="查看全部区域">
          <span class="things-nav__header-label">
            <svg class="things-nav__icon"><use xlink:href="#iconThingsArea"></use></svg>区域
          </span>
          <button type="button" class="things-nav__add" data-add="area" title="新建区域" aria-label="新建区域">
            <svg><use xlink:href="#iconThingsAdd"></use></svg>
          </button>
        </div>
        <div id="things-areas"></div>
      </div>
    `;

    // 标签（整行可点 = 全部标签总览）
    html += `
      <div class="things-nav__section">
        <div class="things-nav__header" data-view="tags" title="查看全部标签">
          <span class="things-nav__header-label">
            <svg class="things-nav__icon"><use xlink:href="#iconThingsTagColor"></use></svg>标签
          </span>
          <button type="button" class="things-nav__add" data-add="tag" title="新建标签" aria-label="新建标签">
            <svg><use xlink:href="#iconThingsAdd"></use></svg>
          </button>
        </div>
        <div id="things-tags"></div>
      </div>
    `;

    html += `
      </div>
      <div class="things-nav__footer">
        <button type="button" class="things-nav__settings" data-footer-action="settings" title="打开 Things 设置" aria-label="打开 Things 设置">
          <svg aria-hidden="true" focusable="false"><use xlink:href="#iconSettings"></use></svg>
          <span>Things 设置</span>
        </button>
      </div>
    </div>`;
    element.innerHTML = html;

    this.bindEvents(element);
    this.renderProjects(element);
    this.renderAreas(element);
    this.renderTags(element);
    this.updateCounts(element);

    this.restoreDockActiveState(element);
  }

  /**
   * 绑定事件
   */
  private bindEvents(element: HTMLElement) {
    // 主要导航点击
    element.querySelectorAll('.things-nav__item').forEach(el => {
      const node = el as HTMLElement;
      const view = node.dataset.view as ViewType;
      const label = node.querySelector('.things-nav__label')?.textContent?.trim();
      if (view && view !== 'search' && label) this.bindAiContextDrag(node, { kind: 'view', value: view, label });
      el.addEventListener('click', () => {
        const view = node.dataset.view as ViewType;
        console.log("[Things] Click:", view);
        this.openThingsTab(view);
        this.setActive(element, view);
      });
    });

    // 区块头整行可点 = 全部项目/全部区域/全部标签 总览（＋ 按钮自身 stopPropagation，不触发导航）
    element.querySelectorAll('.things-nav__header[data-view]').forEach(el => {
      el.addEventListener('click', () => {
        const view = (el as HTMLElement).dataset.view as ViewType;
        if (view) {
          this.openThingsTab(view);
          this.setActive(element, view);
        }
      });
    });

    // 添加项目/区域/标签：弹出悬浮创建卡片（再次点击同类加号自动收起）
    element.querySelectorAll('.things-nav__add').forEach(el => {
      el.addEventListener('mousedown', (e) => {
        e.stopPropagation();
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const type = (el as HTMLElement).dataset.add as 'project' | 'area' | 'tag';
        if (!type) return;
        if (this.createCardKind === type) {
          this.closeCreateCard();
          return;
        }
        this.showCreateCard(element, type, el as HTMLElement);
      });
    });

    element.querySelector('[data-footer-action="settings"]')?.addEventListener('click', () => {
      this.openSetting();
    });
  }

  /**
   * 渲染项目列表（返回是否实际重建 DOM；仅折叠态/备注/标题变化时跳过重建）
   */
  private renderProjects(element: HTMLElement, force = false): boolean {
    const container = element.querySelector<HTMLElement>('#things-projects');
    if (!container) return false;

    const allProjects = this.store.projects.getAll().sort((a, b) => a.order - b.order);
    const sig = JSON.stringify(allProjects.map((item) => [item.id, item.name, item.status, item.areaId || '', item.order]));
    if (!force && container.dataset.renderSig === sig) return false;
    container.dataset.renderSig = sig;

    const projects = allProjects.filter((item) => item.status === 'active');
    const fragment = document.createDocumentFragment();

    for (const p of projects) {
      const row = document.createElement('div');
      row.className = 'things-nav__item things-nav__item--sub things-nav-row';
      row.dataset.view = 'project';
      row.dataset.id = String(p.id);
      row.title = '单击打开 · 拖动排序或添加到 AI';
      // 仅静态图标骨架使用 innerHTML；所有持久化数据都通过 DOM 属性或 textContent 写入。
      row.innerHTML = `
        <span class="things-nav-ring" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16">
            <circle class="things-nav-ring__track" cx="8" cy="8" r="5.8" fill="none" stroke-width="1.8"></circle>
            <circle class="things-nav-ring__arc" cx="8" cy="8" r="5.8" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="36.442" stroke-dashoffset="36.442" transform="rotate(-90 8 8)"></circle>
            <path class="things-nav-ring__check" d="M5.4 8.2l1.7 1.7 3.5-3.5" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path>
          </svg>
        </span>
        <span class="things-nav__label things-nav-row__name"></span>
        <span class="things-nav-row__count"></span>
        <button type="button" class="things-nav-row__edit" title="重命名项目" aria-label="重命名项目"><svg><use xlink:href="#iconThingsPencil"></use></svg></button>
        <button type="button" class="things-nav-row__del" title="删除项目" aria-label="删除项目"><svg aria-hidden="true"><use xlink:href="#iconThingsTrash"></use></svg></button>
      `;
      const label = row.querySelector<HTMLElement>('.things-nav-row__name');
      if (label) label.textContent = String(p.name || '');
      fragment.appendChild(row);
    }

    if (projects.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'things-nav__empty';
      empty.textContent = '暂无';
      fragment.appendChild(empty);
    }

    const previousProjectIds = this.captureHydratedRowIds(container);
    container.replaceChildren(fragment);
    this.animateNewSidebarRows(container, previousProjectIds);

    container.querySelectorAll('.things-nav-row').forEach(el => {
      const node = el as HTMLElement;
      const id = node.dataset.id!;

      // 单击 → 打开项目页（零延迟；改名走悬停 ✎ 按钮，不再用双击）
      node.addEventListener('click', (e) => {
        if (node.dataset.justDragged) { delete node.dataset.justDragged; return; }
        const target = e.target as HTMLElement;
        if (target.closest('.things-nav-row__edit') || target.closest('.things-nav-row__del') || target.closest('.things-nav-row__input')) return;
        this.openThingsTab('project' as ViewType, id);
        this.setActive(element, 'project' as ViewType, id);
      });

      // ✎ 按钮 → 内联改名
      const editBtn = node.querySelector('.things-nav-row__edit');
      editBtn?.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      editBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.startRowRename(element, node, id, 'project');
      });

      this.bindRowDelete(node, id, 'project');
      const project = this.store.projects.get(id);
      if (project) node.dataset.aiContext = JSON.stringify({ kind: 'project', id, value: project.name, label: `项目 · ${project.name}` });
    });
    this.bindSectionDragSort(container, 'project');
    this.updateEntityIndicators(element);
    return true;
  }

  /**
   * 渲染区域列表（返回是否实际重建 DOM；仅折叠态/备注变化时跳过重建）
   */
  private renderAreas(element: HTMLElement, force = false): boolean {
    const container = element.querySelector<HTMLElement>('#things-areas');
    if (!container) return false;

    const areas = this.store.areas.getAll().sort((a, b) => a.order - b.order);
    const sig = JSON.stringify(areas.map((item) => [item.id, item.name, item.order]));
    if (!force && container.dataset.renderSig === sig) return false;
    container.dataset.renderSig = sig;
    const fragment = document.createDocumentFragment();

    for (const a of areas) {
      const row = document.createElement('div');
      row.className = 'things-nav__item things-nav__item--sub things-nav-row';
      row.dataset.view = 'area';
      row.dataset.id = String(a.id);
      row.title = '单击打开 · 拖动排序或添加到 AI';
      row.innerHTML = `
        <svg class="things-nav__icon things-nav__icon--sm"><use xlink:href="#iconThingsLayers"></use></svg>
        <span class="things-nav__label things-nav-row__name"></span>
        <span class="things-nav-row__count"></span>
        <button type="button" class="things-nav-row__edit" title="重命名区域" aria-label="重命名区域"><svg><use xlink:href="#iconThingsPencil"></use></svg></button>
        <button type="button" class="things-nav-row__del" title="删除区域" aria-label="删除区域"><svg aria-hidden="true"><use xlink:href="#iconThingsTrash"></use></svg></button>
      `;
      const label = row.querySelector<HTMLElement>('.things-nav-row__name');
      if (label) label.textContent = String(a.name || '');
      fragment.appendChild(row);
    }

    if (areas.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'things-nav__empty';
      empty.textContent = '暂无';
      fragment.appendChild(empty);
    }

    const previousAreaIds = this.captureHydratedRowIds(container);
    container.replaceChildren(fragment);
    this.animateNewSidebarRows(container, previousAreaIds);

    container.querySelectorAll('.things-nav-row').forEach(el => {
      const node = el as HTMLElement;
      const id = node.dataset.id!;

      // 单击 → 打开区域页（零延迟；改名走悬停 ✎ 按钮，不再用双击）
      node.addEventListener('click', (e) => {
        if (node.dataset.justDragged) { delete node.dataset.justDragged; return; }
        const target = e.target as HTMLElement;
        if (target.closest('.things-nav-row__edit') || target.closest('.things-nav-row__del') || target.closest('.things-nav-row__input')) return;
        this.openThingsTab('area' as ViewType, id);
        this.setActive(element, 'area' as ViewType, id);
      });

      // ✎ 按钮 → 内联改名
      const editBtn = node.querySelector('.things-nav-row__edit');
      editBtn?.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      editBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.startRowRename(element, node, id, 'area');
      });

      this.bindRowDelete(node, id, 'area');
      const area = this.store.areas.get(id);
      if (area) node.dataset.aiContext = JSON.stringify({ kind: 'area', id, value: area.name, label: `区域 · ${area.name}` });
    });
    this.bindSectionDragSort(container, 'area');
    this.updateEntityIndicators(element);
    return true;
  }

  /**
   * 渲染标签列表（树形：子标签缩进；返回是否实际重建 DOM）
   */
  private renderTags(element: HTMLElement, force = false): boolean {
    const container = element.querySelector<HTMLElement>('#things-tags');
    if (!container) return false;

    const allTags = this.store.tags.getAll().sort((a, b) => a.order - b.order);
    const sig = JSON.stringify(allTags.map((item) => [item.id, item.name, item.color || '', item.parentId || '', item.order]));
    if (!force && container.dataset.renderSig === sig) return false;
    container.dataset.renderSig = sig;

    const roots = this.store.tags.getRootTags().sort((a, b) => a.order - b.order);
    const fragment = document.createDocumentFragment();

    const renderLevel = (tags: any[], depth: number) => {
      for (const t of tags) {
        const row = document.createElement('div');
        row.className = `things-nav__item things-nav__item--sub things-tag-row things-nav-row${depth === 0 ? ' things-tag-row--root' : ''}`;
        row.dataset.view = 'tag';
        row.dataset.id = String(t.id);
        row.style.paddingLeft = `${12 + depth * 16}px`;
        row.title = '单击打开 · 拖动排序或添加到 AI';

        // 只接受插件调色板中的颜色，避免同步文件中的任意 CSS 值进入 style。
        const color = TAG_PALETTE.includes(String(t.color || '')) ? String(t.color) : '';
        const dot = document.createElement('span');
        dot.className = `things-tag-row__dot${color ? '' : ' things-tag-row__dot--empty'}`;
        dot.title = color ? '更换颜色' : '设置颜色';
        const dotColor = document.createElement('span');
        if (color) dotColor.style.backgroundColor = color;
        dot.appendChild(dotColor);

        const label = document.createElement('span');
        label.className = 'things-nav__label things-nav-row__name';
        label.textContent = String(t.name || '');

        const count = document.createElement('span');
        count.className = 'things-nav-row__count';

        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'things-nav-row__edit';
        edit.title = '重命名标签';
        edit.innerHTML = '<svg><use xlink:href="#iconThingsPencil"></use></svg>';

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'things-nav-row__del';
        remove.title = '删除标签';
        remove.innerHTML = '<svg aria-hidden="true"><use xlink:href="#iconThingsTrash"></use></svg>';

        row.append(dot, label, count, edit, remove);
        fragment.appendChild(row);
        const children = this.store.tags.getChildTags(t.id).sort((a, b) => a.order - b.order);
        if (children.length) renderLevel(children, depth + 1);
      }
    };
    renderLevel(roots, 0);

    if (roots.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'things-nav__empty';
      empty.textContent = '暂无';
      fragment.appendChild(empty);
    }

    const previousTagIds = this.captureHydratedRowIds(container);
    container.replaceChildren(fragment);
    this.animateNewSidebarRows(container, previousTagIds);

    container.querySelectorAll('.things-tag-row').forEach(el => {
      const row = el as HTMLElement;
      const id = row.dataset.id!;

      // 单击 → 打开标签视图（零延迟；改名走悬停 ✎ 按钮，不再用双击）
      row.addEventListener('click', (e) => {
        if (row.dataset.justDragged) { delete row.dataset.justDragged; return; }
        const target = e.target as HTMLElement;
        if (target.closest('.things-tag-row__dot') || target.closest('.things-nav-row__edit') || target.closest('.things-nav-row__del') || target.closest('.things-nav-row__input')) return;
        this.openThingsTab('tag' as ViewType, id);
        this.setActive(element, 'tag' as ViewType, id);
      });

      // ✎ 按钮 → 内联改名
      const editBtn = row.querySelector('.things-nav-row__edit');
      editBtn?.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      editBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.startRowRename(element, row, id, 'tag');
      });

      // 点色点 → 调色板（再次点击同一色点可收起）
      const dotBtn = row.querySelector('.things-tag-row__dot');
      dotBtn?.addEventListener('mousedown', (e) => {
        e.stopPropagation();
      });
      dotBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.tagPaletteTagId === id) {
          this.closeTagPalette();
          return;
        }
        this.showTagPalette(row, id);
      });

      this.bindRowDelete(row, id, 'tag');
      const tag = this.store.tags.get(id);
      if (tag) row.dataset.aiContext = JSON.stringify({ kind: 'tag', id, value: tag.name, label: `标签 · ${tag.name}` });
    });
    this.bindSectionDragSort(container, 'tag');
    this.updateEntityIndicators(element);
    return true;
  }

  /**
   * 侧边栏分节拖拽排序（同节内）。自定义鼠标拖拽：
   * 5px 阈值区分点击/拖动 → 幽灵卡片跟随 + 邻居挤占动画 + 插入指引线 → 松手按新序列重写 order。
   */
  private bindSectionDragSort(container: Element, kind: 'area' | 'project' | 'tag') {
    // 标签只允许顶层行参与排序（嵌套子标签不介入，避免打乱层级）
    const rowSel = kind === 'tag' ? '.things-tag-row--root' : '.things-nav__item';
    // 子标签虽然不参与层级排序，也允许从整行拖到 AI 输入框。
    const dragSel = kind === 'tag' ? '.things-tag-row' : rowSel;
    container.querySelectorAll(dragSel).forEach(el => {
      const node = el as HTMLElement;
      node.addEventListener('mousedown', (e) => {
        const ev = e as MouseEvent;
        if (ev.button !== 0) return;
        const target = ev.target as HTMLElement;
        // 交互元素上不启动拖拽（加号、标签色点、改名/删除按钮、改名输入框）
        if (target.closest('.things-nav__add') || target.closest('.things-tag-row__dot') ||
            target.closest('.things-nav-row__edit') || target.closest('.things-nav-row__del') ||
            target.closest('.things-nav-row__input')) return;
        ev.preventDefault(); // 阻止文本选中
        this.startSectionDrag(ev, node, container as HTMLElement, kind, rowSel, node.matches(rowSel));
      });
    });
  }

  private bindAiContextDrag(source: HTMLElement, context: AIComposerContext, row: HTMLElement = source) {
    row.dataset.aiContext = JSON.stringify(context);
    source.addEventListener('click', (event) => event.stopPropagation());

    // 项目/区域/标签由整行自定义拖动统一处理；主导航没有排序行为，继续使用原生拖放。
    if (source !== row) return;
    source.draggable = true;
    if (!source.title.includes('拖到 AI 输入框')) {
      source.title = `${source.title ? `${source.title} · ` : ''}拖到 AI 输入框作为新建任务设定`;
    }
    source.addEventListener('dragstart', (event) => {
      const transfer = event.dataTransfer;
      if (!transfer) return;
      transfer.effectAllowed = 'copy';
      transfer.setData(AI_CONTEXT_MIME, JSON.stringify(context));
      transfer.setData('text/plain', context.label);
      row.classList.add('is-ai-context-dragging');
    });
    source.addEventListener('dragend', () => row.classList.remove('is-ai-context-dragging'));
  }

  private startSectionDrag(startEv: MouseEvent, node: HTMLElement, container: HTMLElement, kind: 'area' | 'project' | 'tag', rowSel: string, canSort: boolean) {
    type DragBlock = {
      root: HTMLElement;
      nodes: HTMLElement[];
      top: number;
      bottom: number;
      height: number;
      centerY: number;
    };

    const startX = startEv.clientX;
    const startY = startEv.clientY;
    const rect = node.getBoundingClientRect();
    const scrollEl = container.closest('.things-nav__scroll') as HTMLElement | null;

    // 构建排序块（标签根项连同其缩进子标签作为整体移动，避免层级错乱）
    const rootEls = Array.from(container.querySelectorAll(rowSel)) as HTMLElement[];
    const cTop0 = container.getBoundingClientRect().top;
    const blocks: DragBlock[] = rootEls.map((rootEl) => {
      const nodes: HTMLElement[] = [rootEl];
      if (kind === 'tag') {
        let sib = rootEl.nextElementSibling as HTMLElement | null;
        while (sib && sib.classList.contains('things-tag-row') && !sib.classList.contains('things-tag-row--root')) {
          nodes.push(sib);
          sib = sib.nextElementSibling as HTMLElement | null;
        }
      }
      const firstRect = nodes[0].getBoundingClientRect();
      const lastRect = nodes[nodes.length - 1].getBoundingClientRect();
      const top = firstRect.top - cTop0;
      const bottom = lastRect.bottom - cTop0;
      const height = bottom - top;
      return { root: rootEl, nodes, top, bottom, height, centerY: top + height / 2 };
    });

    const origIdx = blocks.findIndex(b => b.root === node);
    const draggedBlock = origIdx >= 0 ? blocks[origIdx] : null;
    const peerBlocks = blocks.filter((_, idx) => idx !== origIdx);
    const draggedPitch = draggedBlock
      ? (origIdx < blocks.length - 1
          ? blocks[origIdx + 1].top - draggedBlock.top
          : origIdx > 0
            ? draggedBlock.bottom - blocks[origIdx - 1].bottom
            : draggedBlock.height + 2)
      : rect.height + 2;
    const draggedNodes = draggedBlock ? draggedBlock.nodes : [node];
    const originalIds = blocks.map(b => b.root.dataset.id!).filter(Boolean);

    let dragging = false;
    let finished = false;
    let ghost: HTMLElement | null = null;
    let indicator: HTMLElement | null = null;
    let aiDropTarget: HTMLElement | null = null;
    let insertIdx = -1;
    let lastX = startX;
    let lastY = startY;
    let autoScrollRaf = 0;

    const isNearSourceList = (clientX: number, clientY: number): boolean => {
      if (!canSort || origIdx < 0) return false;
      const cRect = container.getBoundingClientRect();
      return clientX >= cRect.left - 56 && clientX <= cRect.right + 56 &&
        clientY >= cRect.top - 32 && clientY <= cRect.bottom + 32;
    };

    const clearPeerShifts = () => {
      for (const block of peerBlocks) {
        for (const el of block.nodes) el.style.transform = '';
      }
    };

    const applyLayout = (pointerY: number) => {
      if (!canSort || origIdx < 0) return;
      const cRect = container.getBoundingClientRect();
      const localY = pointerY - cRect.top;
      let idx = peerBlocks.length;
      for (let i = 0; i < peerBlocks.length; i++) {
        if (localY < peerBlocks[i].centerY) { idx = i; break; }
      }
      if (idx === insertIdx) return;
      insertIdx = idx;

      // 邻居平滑平移一个精确槽距；空槽流向目标位置
      const shiftedPeers: Array<{ top: number; bottom: number }> = [];
      blocks.forEach((block, full) => {
        if (full === origIdx) return;
        let shift = 0;
        if (idx > origIdx && full > origIdx && full <= idx) shift = -draggedPitch;
        else if (idx < origIdx && full >= idx && full < origIdx) shift = draggedPitch;
        const tx = shift ? `translate3d(0, ${shift}px, 0)` : '';
        for (const el of block.nodes) el.style.transform = tx;
        shiftedPeers.push({ top: block.top + shift, bottom: block.bottom + shift });
      });

      // 直接基于目标槽位最终几何坐标定位指引线，避免读取过渡中途的陈旧 DOMRect
      if (indicator) {
        let y: number;
        if (shiftedPeers.length === 0) {
          y = draggedBlock ? draggedBlock.height / 2 : 0;
        } else if (idx <= 0) {
          y = Math.max(0, shiftedPeers[0].top / 2);
        } else if (idx >= shiftedPeers.length) {
          y = shiftedPeers[shiftedPeers.length - 1].bottom + Math.min(draggedPitch / 2, 16);
        } else {
          y = (shiftedPeers[idx - 1].bottom + shiftedPeers[idx].top) / 2;
        }
        indicator.style.top = `${Math.round(y)}px`;
      }
    };

    const stopAutoScroll = () => {
      if (autoScrollRaf) {
        window.cancelAnimationFrame(autoScrollRaf);
        autoScrollRaf = 0;
      }
    };

    const updatePointer = (clientX: number, clientY: number) => {
      if (!ghost) return;
      const dx = clientX - startX;
      const dy = clientY - startY;
      ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.015)`;

      const pointerTarget = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const nextAiTarget = pointerTarget?.closest('.ai-chat__input-container') as HTMLElement | null;
      if (nextAiTarget !== aiDropTarget) {
        aiDropTarget?.classList.remove('is-context-drop');
        aiDropTarget = nextAiTarget;
        aiDropTarget?.classList.add('is-context-drop');
      }

      const inSourceList = !aiDropTarget && isNearSourceList(clientX, clientY);
      ghost.classList.toggle('is-ai-context-target', !!aiDropTarget);
      if (indicator) indicator.style.display = inSourceList ? '' : 'none';

      if (inSourceList) {
        applyLayout(clientY);
      } else if (insertIdx !== -1) {
        insertIdx = -1;
        clearPeerShifts();
      }
    };

    const tickAutoScroll = () => {
      if (!dragging || finished || !scrollEl || aiDropTarget) {
        autoScrollRaf = 0;
        return;
      }
      const sRect = scrollEl.getBoundingClientRect();
      const edge = 36;
      let delta = 0;
      if (lastX >= sRect.left - 40 && lastX <= sRect.right + 40) {
        if (lastY < sRect.top + edge && scrollEl.scrollTop > 0) {
          const ratio = Math.min(1, (sRect.top + edge - lastY) / edge);
          delta = -Math.ceil(3 + ratio * 9);
        } else if (lastY > sRect.bottom - edge && scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight) {
          const ratio = Math.min(1, (lastY - (sRect.bottom - edge)) / edge);
          delta = Math.ceil(3 + ratio * 9);
        }
      }
      if (delta !== 0) {
        scrollEl.scrollTop += delta;
        updatePointer(lastX, lastY);
        autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
      } else {
        autoScrollRaf = 0;
      }
    };

    const ensureAutoScroll = () => {
      if (!autoScrollRaf && scrollEl && dragging && !finished) {
        autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const cleanupVisuals = (restoreNodes = true) => {
      stopAutoScroll();
      document.body.classList.remove('things-is-dragging');
      aiDropTarget?.classList.remove('is-context-drop');
      ghost?.remove();
      indicator?.remove();
      ghost = null;
      indicator = null;
      if (restoreNodes) {
        for (const el of draggedNodes) el.style.visibility = '';
        node.classList.remove('is-ai-context-dragging');
        clearPeerShifts();
      }
    };

    const detach = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onCancel);
    };

    const onCancel = () => {
      if (finished) return;
      finished = true;
      detach();
      if (dragging) cleanupVisuals(true);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onCancel();
      }
    };

    const onMove = (ev: MouseEvent) => {
      if (finished) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        dragging = true;
        ghost = node.cloneNode(true) as HTMLElement;
        ghost.classList.remove('is-active');
        ghost.classList.add('things-drag-ghost');
        ghost.style.left = `${rect.left}px`;
        ghost.style.top = `${rect.top}px`;
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        ghost.style.transform = 'translate3d(0, 0, 0) scale(1.015)';
        document.body.appendChild(ghost);
        document.body.classList.add('things-is-dragging');
        for (const el of draggedNodes) el.style.visibility = 'hidden';
        node.classList.add('is-ai-context-dragging');
        if (canSort) {
          indicator = document.createElement('div');
          indicator.className = 'things-drag-indicator';
          container.appendChild(indicator);
        }
      }
      updatePointer(ev.clientX, ev.clientY);
      ensureAutoScroll();
    };

    const onUp = async (ev: MouseEvent) => {
      if (finished) return;
      finished = true;
      detach();
      if (!dragging) return;

      node.dataset.justDragged = '1'; // 抑制本次拖拽后的 click（避免误触导航）
      window.setTimeout(() => {
        if (node.dataset.justDragged === '1') delete node.dataset.justDragged;
      }, 0);

      const pointerTarget = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const droppedOnAi = pointerTarget?.closest('.ai-chat__input-container') as HTMLElement | null;
      const droppedInSourceList = !droppedOnAi && isNearSourceList(ev.clientX, ev.clientY);
      if (droppedInSourceList && canSort) applyLayout(ev.clientY);

      if (droppedOnAi && node.dataset.aiContext) {
        cleanupVisuals(true);
        try {
          const context = JSON.parse(node.dataset.aiContext) as AIComposerContext;
          window.dispatchEvent(new CustomEvent(AI_CONTEXT_DROP_EVENT, { detail: { context } }));
        } catch {
          // 数据来自本插件渲染的侧边栏；解析失败时取消本次拖动。
        }
        return;
      }

      if (!droppedInSourceList || !canSort || insertIdx < 0 || origIdx < 0) {
        cleanupVisuals(true);
        return;
      }

      const newIds: string[] = [];
      peerBlocks.forEach((b, i) => {
        if (i === insertIdx) newIds.push(node.dataset.id!);
        newIds.push(b.root.dataset.id!);
      });
      if (insertIdx >= peerBlocks.length) newIds.push(node.dataset.id!);

      const changed = newIds.length === originalIds.length && newIds.some((id, idx) => id !== originalIds[idx]);
      if (!changed) {
        cleanupVisuals(true);
        return;
      }

      // 先销毁幽灵与指引线，立即批量提交（乐观同步触发单次重渲染，避免原 DOM 先闪回旧位）
      cleanupVisuals(false);
      try {
        await this.reorderSection(kind, newIds);
      } catch (error) {
        console.error('[Things] Failed to reorder sidebar section:', error);
        showMessage('排序保存失败，请重试', 4000, 'error');
        if (this.dockElement) {
          if (kind === 'area') this.renderAreas(this.dockElement, true);
          else if (kind === 'project') this.renderProjects(this.dockElement, true);
          else this.renderTags(this.dockElement, true);
          this.restoreDockActiveState(this.dockElement);
        }
      }
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onCancel);
  }

  private async reorderSection(kind: 'area' | 'project' | 'tag', ids: string[]) {
    const now = Date.now();
    if (kind === 'area') {
      await this.store.areas.batch(() => {
        ids.forEach((id, order) => {
          const item = this.store.areas.get(id);
          if (item) { item.order = order; item.updated = now; }
        });
      });
    } else if (kind === 'project') {
      await this.store.projects.batch(() => {
        ids.forEach((id, order) => {
          const item = this.store.projects.get(id);
          if (item) { item.order = order; item.updated = now; }
        });
      });
    } else {
      await this.store.tags.batch(() => {
        ids.forEach((id, order) => {
          const item = this.store.tags.get(id);
          if (item) item.order = order;
        });
      });
    }
  }

  /**
   * 悬浮创建卡片（项目/区域/标签统一逻辑）：
   * 弹在侧边栏右缘外，输入框/下拉框等宽；无取消按钮——点卡片外任意处即取消，Enter 创建。
   */
  private prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private captureHydratedRowIds(container: Element): Set<string> | null {
    const el = container as HTMLElement;
    if (!this.dataServicesReady || el.dataset.hydrated !== '1') return null;
    return new Set(
      Array.from(container.querySelectorAll<HTMLElement>('.things-nav-row[data-id]'))
        .map(node => node.dataset.id)
        .filter((id): id is string => Boolean(id)),
    );
  }

  private animateNewSidebarRows(container: Element, previousIds: Set<string> | null) {
    const el = container as HTMLElement;
    if (this.dataServicesReady) el.dataset.hydrated = '1';
    if (!previousIds || this.prefersReducedMotion()) return;
    const added = Array.from(container.querySelectorAll<HTMLElement>('.things-nav-row[data-id]'))
      .filter(node => node.dataset.id && !previousIds.has(node.dataset.id));
    if (added.length === 0 || added.length > 3) return;
    for (const row of added) {
      row.classList.add('is-entering');
      const cleanup = () => row.classList.remove('is-entering');
      row.addEventListener('animationend', cleanup, { once: true });
      window.setTimeout(cleanup, 700);
    }
    added[0].scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  private animateSidebarRowLeave(row: HTMLElement): Promise<void> {
    if (this.prefersReducedMotion() || !row.isConnected) return Promise.resolve();
    const height = row.offsetHeight;
    row.style.height = `${height}px`;
    void row.offsetHeight;
    row.classList.add('is-leaving');
    return new Promise((resolve) => {
      window.setTimeout(resolve, 165);
    });
  }

  private removePopoverWithMotion(el: HTMLElement, immediate = false) {
    el.id = '';
    if (immediate || this.prefersReducedMotion() || !el.isConnected) {
      el.remove();
      return;
    }
    el.classList.add('is-leaving');
    const finish = () => { if (el.isConnected) el.remove(); };
    el.addEventListener('animationend', finish, { once: true });
    window.setTimeout(finish, 160);
  }

  private setCountText(el: HTMLElement | null, next: string) {
    if (!el) return;
    const prev = el.textContent ?? '';
    const ready = this.dataServicesReady && el.dataset.countReady === '1';
    el.textContent = next;
    if (this.dataServicesReady) el.dataset.countReady = '1';
    if (!ready || prev === next || !next || this.prefersReducedMotion()) return;
    el.classList.remove('is-bumping');
    void el.offsetWidth;
    el.classList.add('is-bumping');
    const clear = () => el.classList.remove('is-bumping');
    el.addEventListener('animationend', clear, { once: true });
    window.setTimeout(clear, 240);
  }

  private closeCreateCard(immediate = false) {
    const cleanup = this.createCardCleanup;
    this.createCardCleanup = null;
    this.createCardKind = null;
    if (cleanup) {
      cleanup(immediate);
    } else {
      document.getElementById('things-create-card')?.remove();
    }
  }

  private showCreateCard(element: HTMLElement, kind: 'project' | 'area' | 'tag', anchor: HTMLElement) {
    this.closeCreateCard(true);
    this.closeTagPalette(true);
    this.createCardKind = kind;

    const meta = {
      project: { title: '新建项目', placeholder: '项目名称' },
      area: { title: '新建区域', placeholder: '区域名称' },
      tag: { title: '新建标签', placeholder: '标签名称' },
    }[kind];

    const card = document.createElement('div');
    card.className = 'things-create-card';
    card.id = 'things-create-card';
    card.innerHTML = `
      <div class="things-create-card__title"></div>
      <input type="text" class="things-create-card__field" />
      <button type="button" class="things-create-card__ok">创建</button>
    `;
    const cardTitle = card.querySelector<HTMLElement>('.things-create-card__title');
    if (cardTitle) cardTitle.textContent = meta.title;
    const input = card.querySelector<HTMLInputElement>('input')!;
    input.placeholder = meta.placeholder;
    const okBtn = card.querySelector<HTMLButtonElement>('.things-create-card__ok')!;

    let select: HTMLSelectElement | null = null;
    if (kind === 'project') {
      select = document.createElement('select');
      select.className = 'things-create-card__field';
      const noArea = document.createElement('option');
      noArea.value = '';
      noArea.textContent = '无区域';
      select.appendChild(noArea);
      const areas = this.store.areas.getAll().sort((a, b) => a.order - b.order);
      for (const area of areas) {
        const option = document.createElement('option');
        option.value = String(area.id);
        option.textContent = String(area.name || '');
        select.appendChild(option);
      }
      okBtn.before(select);
    }
    document.body.appendChild(card);

    // 定位：侧边栏右缘外 10px（右侧超出视口时翻到左缘外），纵向贴近加号按钮
    const dockRect = element.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const cardW = card.offsetWidth || 252;
    const cardH = card.offsetHeight;
    let left = dockRect.right + 10;
    if (left + cardW > window.innerWidth - 8) {
      left = Math.max(8, dockRect.left - cardW - 10);
    }
    let top = anchorRect.top - 4;
    if (top + cardH > window.innerHeight - 8) top = window.innerHeight - cardH - 8;
    card.style.left = `${left}px`;
    card.style.top = `${Math.max(8, top)}px`;

    input.focus();

    let submitting = false;
    const onOutside = (e: MouseEvent) => {
      if (!card.contains(e.target as HTMLElement)) this.closeCreateCard();
    };
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') this.closeCreateCard();
    };
    const timer = window.setTimeout(() => {
      if (!card.isConnected) return;
      document.addEventListener('mousedown', onOutside);
      document.addEventListener('keydown', onGlobalKey);
    }, 0);
    this.createCardCleanup = (immediate = false) => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onGlobalKey);
      this.removePopoverWithMotion(card, immediate);
    };

    const submit = async () => {
      if (submitting) return;
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      submitting = true;
      const selectedAreaId = select?.value || undefined;
      // BaseStore.add 同步发布乐观更新：先立即关闭卡片并给出反馈，再在后台等待落盘
      const write = kind === 'project'
        ? this.store.projects.createProject({ name, areaId: selectedAreaId })
        : kind === 'area'
          ? this.store.areas.createArea({ name })
          : this.store.tags.createTag({ name, color: nextTagColor(this.store.tags.count) });
      this.closeCreateCard();
      showMessage(`${kind === 'project' ? '项目' : kind === 'area' ? '区域' : '标签'}已创建: ${name}`);
      try {
        await write;
      } catch (error) {
        console.error('[Things] Create sidebar entity failed:', error);
        showMessage('创建保存失败，已自动回滚，请稍后重试', 5000, 'error');
      }
    };

    okBtn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); void submit(); }
      if (e.key === 'Escape') this.closeCreateCard();
    });
  }

  /**
   * 标签直接操作：点色点弹调色板 / 悬停 ✎ 内联改名 / 按住拖动排序 / × 弹窗确认删除
   */
  private closeTagPalette(immediate = false) {
    const cleanup = this.tagPaletteCleanup;
    this.tagPaletteCleanup = null;
    this.tagPaletteTagId = null;
    if (cleanup) {
      cleanup(immediate);
    } else {
      document.getElementById('things-palette-pop')?.remove();
    }
  }

  private showTagPalette(row: HTMLElement, tagId: string) {
    this.closeCreateCard(true);
    this.closeTagPalette(true);
    this.tagPaletteTagId = tagId;
    const pop = document.createElement('div');
    pop.className = 'things-palette-pop';
    pop.id = 'things-palette-pop';
    pop.innerHTML =
      TAG_PALETTE.map(c => `<span class="things-palette-pop__swatch" data-color="${c}" style="background:${c}" title="${c}"></span>`).join('') +
      `<span class="things-palette-pop__swatch things-palette-pop__none" data-color="" title="无颜色"></span>`;
    document.body.appendChild(pop);

    // 定位：行右侧，纵向居中于该行，超出视口时自动收回
    const rect = row.getBoundingClientRect();
    const popW = pop.offsetWidth || 136;
    const popH = pop.offsetHeight;
    let left = rect.right + 10;
    if (left + popW > window.innerWidth - 8) {
      left = Math.max(8, rect.left - popW - 10);
    }
    let top = rect.top + rect.height / 2 - popH / 2;
    top = Math.max(8, Math.min(top, window.innerHeight - popH - 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    const onOutside = (e: MouseEvent) => {
      if (!pop.contains(e.target as HTMLElement)) this.closeTagPalette();
    };
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.closeTagPalette();
    };
    const timer = window.setTimeout(() => {
      if (!pop.isConnected) return;
      document.addEventListener('mousedown', onOutside);
      document.addEventListener('keydown', onGlobalKey);
    }, 0);
    this.tagPaletteCleanup = (immediate = false) => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onGlobalKey);
      this.removePopoverWithMotion(pop, immediate);
    };

    pop.addEventListener('click', async (e) => {
      const swatch = (e.target as HTMLElement).closest('.things-palette-pop__swatch') as HTMLElement | null;
      if (!swatch) return;
      const nextColor = swatch.dataset.color || undefined;
      this.closeTagPalette();
      try {
        await this.store.tags.updateTag(tagId, { color: nextColor });
      } catch (error) {
        console.error('[Things] Failed to update tag color:', error);
        showMessage('标签颜色保存失败，请重试', 4000, 'error');
      }
    });
  }

  // 悬停 ✎ → 原地变输入框（Enter/失焦保存，Esc 取消）。区域/项目/标签行通用
  private startRowRename(element: HTMLElement, row: HTMLElement, id: string, kind: 'area' | 'project' | 'tag') {
    this.activeRenameCleanup?.();
    const label = row.querySelector('.things-nav-row__name');
    const current = kind === 'area' ? this.store.areas.get(id)?.name
      : kind === 'project' ? this.store.projects.get(id)?.name
      : this.store.tags.get(id)?.name;
    if (!label || !current) return;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'things-nav-row__input';
    input.value = current; // 属性赋值，避免引号注入
    label.replaceWith(input);
    input.focus();
    input.select();

    const restoreSection = () => {
      if (kind === 'area') this.renderAreas(element, true);
      else if (kind === 'project') this.renderProjects(element, true);
      else this.renderTags(element, true);
      this.restoreDockActiveState(element);
    };

    let done = false;
    const onOutside = (e: MouseEvent) => {
      if (e.target === input || input.contains(e.target as Node)) return;
      void finish(true);
    };
    const outsideTimer = window.setTimeout(() => {
      if (!done && input.isConnected) {
        document.addEventListener('mousedown', onOutside, true);
      }
    }, 0);
    const cleanup = () => {
      window.clearTimeout(outsideTimer);
      document.removeEventListener('mousedown', onOutside, true);
      if (this.activeRenameCleanup === cleanup) this.activeRenameCleanup = null;
    };
    this.activeRenameCleanup = cleanup;

    const finish = async (save: boolean) => {
      if (done) return;
      done = true;
      cleanup();
      const name = input.value.trim();
      if (save && name && name !== current) {
        // 先还原普通节点，让随后的 store 事件可正常重渲染该分组
        restoreSection();
        try {
          if (kind === 'area') await this.store.areas.updateArea(id, { name });
          else if (kind === 'project') await this.store.projects.updateProject(id, { name });
          else await this.store.tags.updateTag(id, { name });
          // store 事件会触发对应节重渲染
        } catch (error) {
          console.error('[Things] Rename sidebar entity failed:', error);
          showMessage('重命名失败，请重试', 4000, 'error');
          restoreSection();
        }
      } else {
        restoreSection();
      }
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); void finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); void finish(false); }
    });
    input.addEventListener('blur', () => { void finish(true); });
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 行尾 × 删除：弹出思源原生确认框并说明影响范围，避免行内短暂提示闪现即消失
  private bindRowDelete(row: HTMLElement, id: string, kind: 'area' | 'project' | 'tag') {
    const btn = row.querySelector('.things-nav-row__del');
    if (!btn) return;
    btn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.preventDefault();
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (this.deletingEntityIds.has(id)) return;

      let title = '';
      let body = '';
      if (kind === 'project') {
        const project = this.store.projects.get(id);
        if (!project) return;
        const taskCount = this.store.tasks.getProjectTasks(id).filter(t => !t.parentId).length;
        title = '删除项目';
        body = `确定删除项目「${this.escapeHtml(project.name)}」吗？` +
          (taskCount > 0 ? `<br><br>项目内的 ${taskCount} 个任务将移回收件箱，任务数据不会丢失。` : '');
      } else if (kind === 'area') {
        const area = this.store.areas.get(id);
        if (!area) return;
        const projectCount = this.store.projects.getAreaProjects(id).length;
        const taskCount = this.store.tasks.getAll().filter(t => !t.parentId && t.areaId === id).length;
        const impacts: string[] = [];
        if (projectCount > 0) impacts.push(`${projectCount} 个项目`);
        if (taskCount > 0) impacts.push(`${taskCount} 个直属任务`);
        title = '删除区域';
        body = `确定删除区域「${this.escapeHtml(area.name)}」吗？` +
          (impacts.length ? `<br><br>区域内的 ${impacts.join('和 ')} 将解除区域归属，数据都会保留。` : '');
      } else {
        const tag = this.store.tags.get(id);
        if (!tag) return;
        const taskCount = this.store.tasks.getAll().filter(t => !t.parentId && t.tags.includes(id)).length;
        const childCount = this.store.tags.getChildTags(id).length;
        const impacts: string[] = [];
        if (taskCount > 0) impacts.push(`将从 ${taskCount} 个任务中移除该标签`);
        if (childCount > 0) impacts.push(`${childCount} 个子标签将提升为顶级标签`);
        title = '删除标签';
        body = `确定删除标签「${this.escapeHtml(tag.name)}」吗？` +
          (impacts.length ? `<br><br>${impacts.join('，')}。` : '');
      }

      siyuanConfirm(title, body, async (confirmDialog) => {
        confirmDialog?.destroy?.();
        if (this.deletingEntityIds.has(id)) return;
        this.deletingEntityIds.add(id);
        try {
          await this.animateSidebarRowLeave(row);
          if (kind === 'area') await this.deleteAreaFromSidebar(id);
          else if (kind === 'project') await this.deleteProjectFromSidebar(id);
          else await this.deleteTag(id);
        } catch (error) {
          console.error('[Things] Delete sidebar entity failed:', error);
          showMessage('删除保存失败，已恢复原数据，请稍后重试', 5000, 'error');
        } finally {
          this.deletingEntityIds.delete(id);
        }
      });
    });
  }

  private async deleteAreaFromSidebar(id: string) {
    // 同帧触发项目解绑、任务解绑与区域删除的乐观更新，底层合并为单次多集合原子事务落盘
    const write = this.store.deleteAreaCascade(id);
    if (this.currentThingsView === 'area' && this.currentThingsViewId === id) {
      void this.openThingsTab('areas');
      if (this.dockElement) this.setActive(this.dockElement, 'areas');
    }
    showMessage('区域已删除');
    await write;
  }

  private async deleteProjectFromSidebar(id: string) {
    // 同帧触发任务解绑与项目删除的乐观更新，底层合并为单次多集合原子事务落盘
    const write = this.store.deleteProjectCascade(id);
    if (this.currentThingsView === 'project' && this.currentThingsViewId === id) {
      void this.openThingsTab('projects');
      if (this.dockElement) this.setActive(this.dockElement, 'projects');
    }
    showMessage('项目已删除');
    await write;
  }

  private async deleteTag(tagId: string) {
    // 同帧触发任务引用清理、子标签提升与标签删除的乐观更新，底层合并为单次多集合原子事务落盘
    const tagWrite = this.store.deleteTagCascade(tagId);
    if (this.currentThingsView === 'tag' && this.currentThingsViewId === tagId) {
      void this.openThingsTab('tags');
      if (this.dockElement) this.setActive(this.dockElement, 'tags');
    }
    showMessage('标签已删除');
    await tagWrite;
  }

  /**
   * 设置选中状态
   */
  private setActive(element: HTMLElement, view: ViewType, id?: string) {
    const isEntityView = view === 'project' || view === 'area' || view === 'tag';
    element.querySelectorAll('.things-nav__item').forEach(el => {
      el.classList.remove('is-active');
      const elView = (el as HTMLElement).dataset.view;
      const elId = (el as HTMLElement).dataset.id;
      // 项目/区域/标签必须同时匹配实体 ID。同步恢复时即使 ID 暂时缺失，
      // 也不能把同 view 的所有行一起激活。
      const matches = elView === view && (isEntityView ? !!id && elId === id : !id || elId === id);
      if (matches) {
        el.classList.add('is-active');
      }
    });
    // 总览视图（项目/区域/标签）时高亮对应区块头
    element.querySelectorAll('.things-nav__header[data-view]').forEach(el => {
      el.classList.toggle('is-active', (el as HTMLElement).dataset.view === view);
    });
  }

  private restoreDockActiveState(element: HTMLElement) {
    const hasLiveTab = this.hasLiveThingsTab();
    const view = hasLiveTab ? this.currentThingsView : this.getConfiguredThingsView();
    const viewId = hasLiveTab ? this.currentThingsViewId : undefined;
    this.setActive(element, view, viewId);
  }

  /**
   * 更新计数
   */
  private updateCounts(element: HTMLElement) {
    const counts: Record<string, number> = {
      inbox: this.store.tasks.getInboxTasks().length,
      today: this.store.tasks.getTodayTasks().length,
      upcoming: this.store.tasks.getUpcomingTasks().length,
      anytime: this.store.tasks.getAnytimeTasks().length,
      someday: this.store.tasks.getSomedayTasks().length,
    };

    element.querySelectorAll('[data-count]').forEach(el => {
      const node = el as HTMLElement;
      const view = node.dataset.count;
      const count = counts[view] || 0;
      this.setCountText(node, count > 0 ? String(count) : '');
    });

    this.updateEntityIndicators(element);
  }

  /**
   * 同步侧边栏项目迷你进度环与项目/区域/标签的未完成任务计数
   */
  private updateEntityIndicators(element: HTMLElement) {
    const NAV_RING_CIRCUMFERENCE = 2 * Math.PI * 5.8;
    const allTasks = this.store.tasks.getAll();
    const projectAreaMap = new Map<string, string>();
    for (const project of this.store.projects.getAll()) {
      if (project.areaId) projectAreaMap.set(project.id, project.areaId);
    }

    const projectStats = new Map<string, { todo: number; done: number; total: number }>();
    const areaTodoCounts = new Map<string, number>();
    const tagTodoCounts = new Map<string, number>();

    for (const task of allTasks) {
      if (task.parentId || task.status === 'canceled') continue;

      if (task.projectId) {
        let stat = projectStats.get(task.projectId);
        if (!stat) {
          stat = { todo: 0, done: 0, total: 0 };
          projectStats.set(task.projectId, stat);
        }
        stat.total += 1;
        if (task.status === 'done') stat.done += 1;
        else stat.todo += 1;
      }

      if (task.status === 'todo') {
        const resolvedAreaId = task.projectId ? projectAreaMap.get(task.projectId) : task.areaId;
        if (resolvedAreaId) {
          areaTodoCounts.set(resolvedAreaId, (areaTodoCounts.get(resolvedAreaId) || 0) + 1);
        }
        for (const tagId of task.tags || []) {
          tagTodoCounts.set(tagId, (tagTodoCounts.get(tagId) || 0) + 1);
        }
      }
    }

    element.querySelectorAll<HTMLElement>('#things-projects .things-nav-row').forEach(row => {
      const id = row.dataset.id;
      if (!id) return;
      const stat = projectStats.get(id) || { todo: 0, done: 0, total: 0 };
      const countEl = row.querySelector<HTMLElement>('.things-nav-row__count');
      this.setCountText(countEl, stat.todo > 0 ? String(stat.todo) : '');

      const ringEl = row.querySelector<HTMLElement>('.things-nav-ring');
      const arcEl = row.querySelector<SVGCircleElement>('.things-nav-ring__arc');
      const isComplete = stat.total > 0 && stat.done === stat.total;
      const hasProgress = stat.total > 0 && stat.done > 0;
      if (ringEl) {
        ringEl.classList.toggle('has-progress', hasProgress);
        ringEl.classList.toggle('is-complete', isComplete);
      }
      if (arcEl) {
        const offset = hasProgress
          ? NAV_RING_CIRCUMFERENCE * (1 - stat.done / stat.total)
          : NAV_RING_CIRCUMFERENCE;
        arcEl.style.strokeDashoffset = offset.toFixed(3);
      }
    });

    element.querySelectorAll<HTMLElement>('#things-areas .things-nav-row').forEach(row => {
      const id = row.dataset.id;
      if (!id) return;
      const count = areaTodoCounts.get(id) || 0;
      const countEl = row.querySelector<HTMLElement>('.things-nav-row__count');
      this.setCountText(countEl, count > 0 ? String(count) : '');
    });

    element.querySelectorAll<HTMLElement>('#things-tags .things-nav-row').forEach(row => {
      const id = row.dataset.id;
      if (!id) return;
      const count = tagTodoCounts.get(id) || 0;
      const countEl = row.querySelector<HTMLElement>('.things-nav-row__count');
      this.setCountText(countEl, count > 0 ? String(count) : '');
    });
  }

  /**
   * 打开标签页（复用已有标签，不重复创建）
   */
  public openMobileTaskPage(view: ViewType, viewId?: string, searchQuery = "") {
    if (!this.isMobileFrontend) return;
    this.currentThingsView = view;
    this.currentThingsViewId = viewId || undefined;

    // 对齐思源移动端打开文档的行为：先收起侧栏和遮罩，再在主界面展示内容。
    const mask = document.querySelector<HTMLElement>(".side-mask");
    if (mask && !mask.classList.contains("fn__none")) {
      mask.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    }
    for (const id of ["sidebar", "sidebarRight", "model", "menu"]) {
      const element = document.getElementById(id);
      if (element) element.style.transform = "";
    }
    if (mask) {
      mask.style.opacity = "";
      window.setTimeout(() => mask.classList.add("fn__none"), 220);
    }
    try { (window as any).siyuan?.menus?.menu?.remove?.(); } catch { /* best effort */ }

    const props = {
      store: this.store,
      plugin: this,
      view,
      viewId: viewId || undefined,
      searchQuery,
      title: this.getViewTitle(view, viewId),
    };
    if (this.mobileTaskApp && this.mobileTaskHost?.isConnected) {
      this.mobileTaskApp.$set(props);
      return;
    }

    this.closeMobileTaskPage();
    const host = document.createElement("div");
    host.className = "things-mobile-task-host";
    // 原生侧滑监听在 document 上；独立容器避免编辑器变换、裁切与隐藏状态影响任务页。
    document.body.appendChild(host);
    this.mobileTaskHost = host;
    this.mobileTaskApp = new MobileTaskPage({ target: host, props });
  }

  public closeMobileTaskPage() {
    this.mobileTaskApp?.$destroy?.();
    this.mobileTaskApp = null;
    this.mobileTaskHost?.remove();
    this.mobileTaskHost = null;
  }

  private async openThingsTab(view: ViewType, viewId?: string, searchQuery?: string, activate = true) {
    if (activate) this.cancelDockNavigation();
    const requestRevision = this.dockNavigationRevision;
    console.log("[Things] Opening tab:", view, viewId);
    this.currentThingsView = view;
    this.currentThingsViewId = viewId || undefined;

    if (this.isMobileFrontend) {
      this.openMobileTaskPage(view, viewId, searchQuery || "");
      return;
    }

    const title = this.getViewTitle(view, viewId);

    // 如果已有界面，直接更新内容。自定义页签 init 时应用可能先于 Tab 引用就绪，
    // 这段窗口期同样必须复用，否则区域内点击项目会额外创建一个项目页签。
    if (this.hasLiveThingsTab()) {
      const state = { view, viewId: viewId || undefined, searchQuery: searchQuery || '' };
      if (this.thingsTabElement) (this.thingsTabElement as any).__thingsView = state;
      if (this.thingsTab?.model) this.thingsTab.model.data = { ...this.thingsTab.model.data, ...state };
      this.thingsApp.$set({
        view: view,
        viewId: viewId || undefined,
        searchQuery: searchQuery || "",
      });
      this.updateTabTitle(title);
      this.updateTabIcon(this.getViewIcon(view));
      // A selected header in another split is not necessarily the active pane.
      const head = this.getLiveThingsTabHead();
      const tab = this.getRuntimeTabs().find(tab => tab.headElement === head) || this.thingsTab;
      if (activate) this.focusRuntimeTab(tab, head);
      return;
    }

    // 同步后的布局恢复可能只留下页签 DOM，而暂时丢失 Custom/Tab 内存引用。
    // 先尝试从稳定内容标记恢复；若只能找到页签头，也只聚焦它并等待 SiYuan
    // 恢复对应模型，绝不能在已有页签旁再创建一个重复页签。
    if (this.recoverThingsTabReferences() && this.hasLiveThingsTab()) {
      return this.openThingsTab(view, viewId, searchQuery, activate);
    }
    if (this.focusExistingThingsTab(activate)) {
      if (!activate) return;
      // 聚焦页签会触发 SiYuan 恢复自定义模型；短暂等待后若引用已回来，
      // 再把本次目标视图同步进去。无论恢复是否完成，当前调用都不会进入
      // openTab 创建分支，因此不会生成重复页签。
      window.setTimeout(() => {
        if (!this.isDockNavigationCurrent(requestRevision)) return;
        this.recoverThingsTabReferences();
        if (this.hasLiveThingsTab()) void this.openThingsTab(view, viewId, searchQuery);
      }, 80);
      return;
    }

    this.thingsApp = null;
    this.thingsTab = null;
    this.thingsTabElement = null;

    // Serialize creation: startup, Dock clicks and sidebar clicks can arrive in
    // the same frame, but only one custom tab may be created.
    if (this.openingThingsTab) {
      await this.openingThingsTab;
      if (activate && this.isDockNavigationCurrent(requestRevision) && this.hasLiveThingsTab()) {
        return this.openThingsTab(view, viewId, searchQuery);
      }
      return;
    }
    this.openingThingsTab = openTab({
      app: this.app,
      keepCursor: true,
      custom: {
        icon: this.getViewIcon(view),
        title: title,
        data: {
          view: view,
          viewId: viewId || null,
          searchQuery: searchQuery || null,
        },
        id: this.name + TAB_TYPE,
      },
    });
    try {
      this.thingsTab = await this.openingThingsTab;
      this.markThingsTab(this.thingsTab);
      if (activate && this.isDockNavigationCurrent(requestRevision)) this.focusRuntimeTab(this.thingsTab);
    } finally {
      this.openingThingsTab = null;
    }
  }

  /**
   * 更新标签页标题（直接操作 DOM，确保对恢复的标签页也生效）
   */
  private updateTabTitle(title: string) {
    const referencedHead = this.thingsTab?.headElement as HTMLElement | undefined;
    // 只调用仍连接在当前布局中的 Tab 模型；同步前的旧模型可能保留方法，
    // 但调用后会操作已销毁节点并中断本次导航。
    if (this.thingsTab && referencedHead?.isConnected) this.thingsTab.title = title;
    if (referencedHead?.isConnected && typeof this.thingsTab?.updateTitle === 'function') {
      this.thingsTab.updateTitle(title);
    }
    // 直接更新 headElement 中的标题文本
    const headEl = this.getLiveThingsTabHead();
    console.log("[Things] updateTabTitle:", title, "headEl:", !!headEl);
    if (headEl) {
      const textEl = headEl.querySelector('.item__text')
        || headEl.querySelector('[class*="text"]')
        || headEl.querySelector('span');
      if (textEl) {
        textEl.textContent = title;
      }
    }
  }

  /**
   * 更新标签页图标（直接操作 DOM）
   */
  private updateTabIcon(iconName: string) {
    const referencedHead = this.thingsTab?.headElement as HTMLElement | undefined;
    if (this.thingsTab && referencedHead?.isConnected) this.thingsTab.icon = iconName;
    if (referencedHead?.isConnected && typeof this.thingsTab?.setDocIcon === 'function') {
      this.thingsTab.setDocIcon(iconName);
    }
    const headEl = this.getLiveThingsTabHead();
    if (headEl) {
      const useEl = headEl.querySelector('use');
      if (useEl) {
        useEl.setAttribute('xlink:href', `#${iconName}`);
      }
    }
  }

  /**
   * 获取视图对应的图标名（映射表唯一来源：src/icons/index.ts）
   */
  private getViewIcon(view: ViewType): string {
    return getViewIconId(view);
  }

  /**
   * 获取视图标题
   */
  private getViewTitle(view: ViewType, viewId?: string): string {
    const titles: Record<string, string> = {
      inbox: "收件箱",
      today: "今天",
      upcoming: "计划",
      anytime: "随时",
      someday: "某天",
      log: "日志",
      search: "搜索",
    };

    if (view === "project" && viewId) {
      const p = this.store.projects.get(viewId);
      return p?.name || "项目";
    }
    if (view === "area" && viewId) {
      const a = this.store.areas.get(viewId);
      return a?.name || "区域";
    }
    if (view === "tag" && viewId) {
      const t = this.store.tags.get(viewId);
      return t?.name || "标签";
    }

    return titles[view] || "Things";
  }

  /**
   * 快速添加任务
   */
  private quickAddTask() {
    const dialog = new Dialog({
      title: "快速添加任务",
      content: `
        <div style="padding: 16px;">
          <input type="text" class="b3-text-field fn__block" id="things-quick-title" placeholder="输入任务标题..." autofocus />
          <div style="margin-top: 12px; text-align: right;">
            <button class="b3-button b3-button--text" id="things-quick-cancel">取消</button>
            <button class="b3-button b3-button--text" id="things-quick-add">添加</button>
          </div>
        </div>
      `,
      width: "400px",
    });

    const input = dialog.element.querySelector("#things-quick-title") as HTMLInputElement;
    const addBtn = dialog.element.querySelector("#things-quick-add") as HTMLButtonElement;
    const cancelBtn = dialog.element.querySelector("#things-quick-cancel") as HTMLButtonElement;

    setTimeout(() => input?.focus(), 100);

    let submitting = false;
    const handleAdd = async () => {
      if (submitting) return;
      const title = input.value.trim();
      if (!title) return;
      submitting = true;
      addBtn.disabled = true;
      try {
        await this.store.tasks.createTask({ title });
        showMessage(`任务已添加: ${title}`);
        dialog.destroy();
        if (this.dockElement) {
          this.updateCounts(this.dockElement);
        }
      } catch (error) {
        console.error("[Things] Quick add task failed:", error);
        showMessage(`添加任务失败：${(error as Error).message}`, 5000, "error");
        submitting = false;
        addBtn.disabled = false;
      }
    };

    addBtn.addEventListener("click", () => { void handleAdd(); });
    input.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") { e.preventDefault(); void handleAdd(); }
      if (e.key === "Escape") dialog.destroy();
    });
    cancelBtn.addEventListener("click", () => dialog.destroy());
  }

  /**
   * 块右键菜单
   */
  private blockIconEvent({ detail }: any) {
    detail.menu.addItem({
      id: "things_create_task",
      iconHTML: "",
      label: "创建任务",
      click: async () => {
        const blocks = detail.blockElements;
        if (blocks.length === 0) return;

        const firstBlock = blocks[0];
        const title = firstBlock.textContent?.trim() || "新任务";
        const blockId = firstBlock.dataset.nodeId;

        await this.store.tasks.createTask({
          title: title.substring(0, 100),
          blockId,
        });

        showMessage(`任务已创建`);
        if (this.dockElement) {
          this.updateCounts(this.dockElement);
        }
      },
    });
  }

  /**
   * 打开设置
   */
  private openDataCenter(dialog: Dialog): void {
    const id = this.store.storage.docId;
    if (!id) return;
    dialog.destroy();
    if (this.isMobileFrontend) {
      this.closeMobileTaskPage();
      openMobileFileById(this.app, id);
    } else openTab({ app: this.app, doc: { id } });
  }

  openSetting(): void {
    let disposeAI = () => {};
    const dialog = new Dialog({
      title: "Things 设置",
      content: '<div id="things-settings"></div>',
      width: "760px",
      height: "640px",
      destroyCallback: () => { disposeAI(); this.accountSettingsDisposers.delete(disposeAI); },
    });
    dialog.element.classList.add('things-settings-dialog');

    const settingsEl = dialog.element.querySelector("#things-settings");
    if (settingsEl) {
      const generalDraft = createSettingsDraft(this.settingUtils, ['defaultView', 'tabFollowsSidebar', 'aiEnabled']);
      const updatesDraft = createSettingsDraft(this.settingUtils, ['githubAutoUpdate']);
      const draftControls = new Map<string, HTMLElement>();
      const getDraftControl = (key: string): HTMLElement | undefined => {
        if (draftControls.has(key)) return draftControls.get(key);
        const original = this.settingUtils.getElement(key);
        if (!original) return undefined;
        const control = original.cloneNode(true) as HTMLElement;
        const item = this.settingUtils.settings.get(key);
        item?.setEleVal?.(control, item.value);
        draftControls.set(key, control);
        return control;
      };
      const generalSection = document.createElement("section");
      generalSection.className = "things-settings__section things-settings__section--first things-settings__category";
      const generalTitle = document.createElement("div");
      generalTitle.className = "things-settings__category-title";
      generalTitle.textContent = "通用设置";
      generalSection.appendChild(generalTitle);
      settingsEl.appendChild(generalSection);

      // 添加默认视图设置
      const defaultViewKey = "defaultView";
      const defaultViewEl = getDraftControl(defaultViewKey);
      if (defaultViewEl) {
        const item = this.settingUtils.settings.get(defaultViewKey);
        if (item && item.setEleVal) {
          item.setEleVal(defaultViewEl, item.value);
        }

        const wrapper = document.createElement("div");
        wrapper.className = "things-settings__category-item";

        const label = document.createElement("label");
        label.className = "things-settings__section-title";
        label.textContent = "启动时默认显示";
        wrapper.appendChild(label);

        const desc = document.createElement("div");
        desc.className = "things-settings__section-desc";
        desc.textContent = "指定启动页时，会将思源启动行为设为“关闭所有页签”；选择“不打开”则保留原设置。";
        wrapper.appendChild(desc);

        defaultViewEl.addEventListener('change', () => {
          generalDraft.set(defaultViewKey, (defaultViewEl as HTMLSelectElement).value);
          generalNotice.textContent = '修改尚未保存，点击底部“保存”后生效。';
        });

        defaultViewEl.classList.add("things-settings__section-control");
        wrapper.appendChild(defaultViewEl);
        generalSection.appendChild(wrapper);
      }

      // 标签页与侧边栏联动开关
      const tabFollowKey = "tabFollowsSidebar";
      const tabFollowEl = getDraftControl(tabFollowKey) as HTMLInputElement | undefined;
      if (tabFollowEl) {
        const item = this.settingUtils.settings.get(tabFollowKey);
        item?.setEleVal?.(tabFollowEl, item.value);

        const section = document.createElement("section");
        section.className = "things-settings__category-item";
        const wrapper = document.createElement("div");
        wrapper.className = "things-settings__ai-toggle";

        const copy = document.createElement("div");
        copy.className = "things-settings__ai-toggle-copy";
        const label = document.createElement("div");
        label.className = "things-settings__ai-toggle-title";
        label.textContent = item?.title || "标签页联动侧边栏";
        const desc = document.createElement("div");
        desc.className = "things-settings__ai-toggle-desc";
        desc.textContent = item?.description || "切换标签页时自动切换并定位对应侧边栏";
        copy.append(label, desc);
        wrapper.append(copy, tabFollowEl);
        section.appendChild(wrapper);
        generalSection.appendChild(section);

        tabFollowEl.addEventListener('change', () => {
          generalDraft.set(tabFollowKey, tabFollowEl.checked);
          generalNotice.textContent = '修改尚未保存，点击底部“保存”后生效。';
        });
      }

      // GitHub 直连更新放在“维护与支持”，手动检查使用开关旁的图标按钮。
      let githubUpdateSection: HTMLElement | null = null;
      const githubUpdateKey = "githubAutoUpdate";
      const githubUpdateEl = getDraftControl(githubUpdateKey) as HTMLInputElement | undefined;
      if (githubUpdateEl) {
        const item = this.settingUtils.settings.get(githubUpdateKey);
        item?.setEleVal?.(githubUpdateEl, item.value);

        const section = document.createElement("div");
        section.className = "things-settings__maintenance-toggle";
        const wrapper = document.createElement("div");
        wrapper.className = "things-settings__ai-toggle";
        const copy = document.createElement("div");
        copy.className = "things-settings__ai-toggle-copy";
        const label = document.createElement("div");
        label.className = "things-settings__ai-toggle-title";
        label.textContent = item?.title || "从 GitHub 自动更新";
        const desc = document.createElement("div");
        desc.className = "things-settings__ai-toggle-desc";
        desc.textContent = item?.description || "绕过思源集市，直接从 Things 官方仓库获取正式版";
        copy.append(label, desc);

        const checkButton = document.createElement("button");
        checkButton.type = "button";
        checkButton.className = 'things-settings__action-button';
        setRefreshButton(checkButton, '检查更新');
        const updateControls = document.createElement('div');
        updateControls.className = 'things-settings__toggle-controls';
        updateControls.append(checkButton, githubUpdateEl);
        wrapper.append(copy, updateControls);
        section.appendChild(wrapper);
        checkButton.addEventListener('click', () => this.openGitHubUpdateDialog());
        githubUpdateEl.addEventListener('change', () => updatesDraft.set(githubUpdateKey, githubUpdateEl.checked));
        githubUpdateSection = section;
      }

      const aiEnabledKey = 'aiEnabled';
      const aiEnabledEl = getDraftControl(aiEnabledKey) as HTMLInputElement | undefined;
      if (aiEnabledEl) {
        const item = this.settingUtils.settings.get(aiEnabledKey);
        item?.setEleVal?.(aiEnabledEl, item.value);
        const enabledRow = document.createElement('div');
        enabledRow.className = 'things-settings__category-item';
        const enabledToggle = document.createElement('label');
        enabledToggle.className = 'things-settings__ai-toggle';
        const copy = document.createElement('div');
        copy.className = 'things-settings__ai-toggle-copy';
        const title = document.createElement('div');
        title.className = 'things-settings__ai-toggle-title';
        title.textContent = '启用 AI 功能';
        const description = document.createElement('div');
        description.className = 'things-settings__ai-toggle-desc';
        description.textContent = '关闭后隐藏 AI 入口，已保存的账号与 API 设置会保留。';
        copy.append(title, description);
        enabledToggle.append(copy, aiEnabledEl);
        enabledRow.appendChild(enabledToggle);
        generalSection.appendChild(enabledRow);
        aiEnabledEl.addEventListener('change', () => {
          generalDraft.set(aiEnabledKey, aiEnabledEl.checked);
          generalNotice.textContent = '修改尚未保存，点击底部“保存”后生效。';
        });
      }
      const generalNotice = document.createElement('p');
      generalNotice.className = 'things-settings__connection-notice';
      generalNotice.setAttribute('role', 'status');
      generalSection.appendChild(generalNotice);
      const aiView = createAISettingsView({
        settings: this.settingUtils,
        changed: () => window.dispatchEvent(new Event('things-ai-config-change')),
        close: () => dialog.destroy(),
        openURL: url => {
          if (url !== 'https://auth.openai.com/codex/device') return;
          try {
            const shell = (window as any).require?.('electron')?.shell;
            if (shell?.openExternal) { void shell.openExternal(url); return; }
          } catch { /* Browser frontends use an ordinary external tab. */ }
          window.open(url, '_blank', 'noopener,noreferrer');
        },
      });
      disposeAI = aiView.dispose;
      this.accountSettingsDisposers.add(disposeAI);

      const maintenanceSection = document.createElement("section");
      maintenanceSection.className = "things-settings__section things-settings__maintenance";
      const maintenanceTitle = document.createElement("div");
      maintenanceTitle.className = "things-settings__maintenance-title";
      maintenanceTitle.textContent = "数据管理";
      maintenanceSection.appendChild(maintenanceTitle);
      if (githubUpdateSection) maintenanceSection.appendChild(githubUpdateSection);

      const syncSection = document.createElement('div');
      syncSection.className = 'things-settings__maintenance-toggle';
      const syncRow = document.createElement('label');
      syncRow.className = 'things-settings__ai-toggle';
      const syncCopy = document.createElement('div');
      syncCopy.className = 'things-settings__ai-toggle-copy';
      const syncTitle = document.createElement('div');
      syncTitle.className = 'things-settings__ai-toggle-title';
      syncTitle.textContent = '忽略 Things 插件程序同步';
      const syncDescription = document.createElement('div');
      syncDescription.className = 'things-settings__ai-toggle-desc';
      syncDescription.textContent = '关闭后移除 Things 专用忽略规则，任务和设置仍按思源规则同步。';
      syncCopy.append(syncTitle, syncDescription);
      const syncToggle = document.createElement('input');
      syncToggle.type = 'checkbox';
      syncToggle.className = 'b3-switch';
      syncToggle.setAttribute('aria-label', syncTitle.textContent);
      syncToggle.disabled = true;
      syncRow.append(syncCopy, syncToggle);
      const syncStatus = document.createElement('div');
      syncStatus.className = 'things-settings__ai-toggle-desc';
      syncStatus.setAttribute('role', 'status');
      syncStatus.textContent = '正在读取同步规则…';
      syncSection.append(syncRow, syncStatus);
      maintenanceSection.appendChild(syncSection);
      let savedSyncIgnored: boolean | undefined;
      void readSyncIgnore().then(content => {
        savedSyncIgnored = hasThingsSyncIgnore(content);
        syncToggle.checked = savedSyncIgnored;
        syncToggle.disabled = false;
        syncStatus.textContent = syncToggle.checked
          ? '当前忽略插件程序同步。' : '未设置 Things 专用忽略规则；其他同步规则仍然生效。';
      }).catch(() => {
        syncStatus.textContent = '无法读取同步规则，请重新打开设置重试。';
      });
      syncToggle.addEventListener('change', () => {
        syncStatus.textContent = '修改尚未保存，点击底部“保存”后生效。';
      });

      const maintenanceActions = document.createElement("div");
      maintenanceActions.className = "things-settings__data-actions";

      const storageStatus = document.createElement('div');
      storageStatus.textContent = this.store.storage.mode === 'database'
        ? (this.store.storage.notesInDatabase ? '数据存储：思源原生数据库（含备注和图片）' : '数据存储：思源原生数据库；备注仍使用独立文档。')
        : this.store.storage.mode === 'legacy' ? '数据存储：旧版文件。迁移前请先检查数据。'
        : '数据暂未加载，请点击“重新加载数据”重试。';
      maintenanceSection.appendChild(storageStatus);
      const storageDetails = document.createElement('div');
      storageDetails.style.cssText = 'white-space:pre-wrap;max-height:180px;overflow:auto;font-size:12px;';
      maintenanceSection.appendChild(storageDetails);
      const dataButton = document.createElement('button');
      const migrateButton = document.createElement('button');
      migrateButton.className = 'things-settings__action-button';
      migrateButton.textContent = '备份并迁移';
      migrateButton.disabled = true;
      migrateButton.hidden = this.store.storage.mode !== 'legacy';
      dataButton.className = 'things-settings__action-button';
      dataButton.textContent = this.store.storage.mode === 'database' ? '打开数据中心' : '检查迁移数据';
      dataButton.hidden = this.store.storage.mode === 'starting';
      dataButton.addEventListener('click', async () => {
        if (this.store.storage.docId) {
          this.openDataCenter(dialog);
          return;
        }
        dataButton.disabled = true;
        try {
          const report = await this.store.storage.inspectMigration();
          storageStatus.textContent = `运行版本和旧缓存检查通过。${migrationCounts(report)}。${report.errors.length} 个错误，${report.warnings.length} 个待核对项。此次检查未写入数据。`;
          storageDetails.textContent = migrationIssues(report);
          migrateButton.disabled = report.errors.length > 0;
        } catch (error) { showMessage(`数据检查失败：${(error as Error).message}`, 7000, 'error'); }
        finally { dataButton.disabled = false; }
      });
      maintenanceActions.appendChild(dataButton);
      const locationButton = document.createElement('button');
      locationButton.className = 'things-settings__action-button';
      locationButton.textContent = '移入数据库笔记本';
      locationButton.hidden = this.store.storage.mode !== 'database';
      locationButton.addEventListener('click', async () => {
        locationButton.disabled = true;
        storageDetails.textContent = '正在备份并校验数据中心位置…';
        try {
          await this.store.storage.moveToSharedNotebook();
          await this.refreshStorage();
          storageDetails.textContent = '数据中心及子文档已移入数据库笔记本，原有 ID、表和关联已校验保留。';
        } catch (error) {
          storageDetails.textContent = `位置调整未完成：${(error as Error).message}`;
          showMessage(storageDetails.textContent, 7000, 'error');
        } finally { locationButton.disabled = false; }
      });
      maintenanceActions.appendChild(locationButton);
      const reloadDataButton = document.createElement('button');
      reloadDataButton.className = 'things-settings__action-button';
      setRefreshButton(reloadDataButton, '重新加载数据');
      reloadDataButton.addEventListener('click', async () => {
        reloadDataButton.disabled = true;
        setRefreshButton(reloadDataButton, '正在重新加载数据', true);
        try {
          await this.refreshStorage();
          storageStatus.textContent = this.store.storage.mode === 'database'
            ? (this.store.storage.notesInDatabase ? '数据存储：思源原生数据库（含备注和图片）' : '数据存储：思源原生数据库；备注仍使用独立文档。')
            : '数据存储：旧版文件。迁移前请先检查数据。';
          storageDetails.textContent = '数据已重新加载。';
          dataButton.hidden = false;
          dataButton.textContent = this.store.storage.mode === 'database' ? '打开数据中心' : '检查迁移数据';
          migrateButton.hidden = this.store.storage.mode !== 'legacy';
          locationButton.hidden = this.store.storage.mode !== 'database';
          migrateButton.disabled = true;
        } catch (error) {
          storageDetails.textContent = `加载失败：${(error as Error).message}`;
          showMessage(storageDetails.textContent, 7000, 'error');
        } finally {
          reloadDataButton.disabled = false;
          setRefreshButton(reloadDataButton, '重新加载数据');
        }
      });
      maintenanceActions.prepend(reloadDataButton);
      migrateButton.addEventListener('click', async () => {
        migrateButton.disabled = true;
        let canRetry = true;
        try {
          const report = await this.store.storage.inspectMigration();
          storageDetails.textContent = migrationIssues(report);
          if (report.errors.length) {
            canRetry = false;
            showMessage('数据检查发现错误，请先处理后再迁移。', 6000, 'error');
            return;
          }
          siyuanConfirm('迁移到思源数据库',
            `${migrationCounts(report)}。<br><br>将先保存原始备份，再创建 Things 数据中心和 7 张数据库表，备注和图片保存在对应记录中。${report.warnings.length ? `<br>${report.warnings.length} 个待核对项会按原样保留。` : ''}<br>逐项核对成功后才切换；原始文件和备份继续保留。迁移期间请暂停其他设备上的 Things 编辑。`,
            async (confirmation) => {
              confirmation.destroy();
              migrateButton.disabled = true;
              dataButton.disabled = true;
              try {
                await this.store.storage.migrateLegacy((stage) => { storageStatus.textContent = MIGRATION_STAGES[stage] || stage; });
                await this.store.loadAll();
                storageStatus.textContent = `迁移完成：${migrationCounts(report)}。原始备份：storage/petal/siyuan-things/things-storage-original-v1.json`;
                dataButton.textContent = '打开数据中心';
                migrateButton.hidden = true;
                if (this.dockElement) this.updateCounts(this.dockElement);
                showMessage('Things 已使用思源数据库，原始备份已保留。', 6000);
              } catch (error) {
                storageStatus.textContent = this.store.storage.mode === 'database'
                  ? '已切换数据源，后续加载未完成。请重新加载 Things，核对恢复结果。'
                  : '迁移未完成，原始数据已保留。请重新加载 Things，核对当前数据源后再重试。';
                showMessage(`迁移未完成：${(error as Error).message}`, 10000, 'error');
              } finally { dataButton.disabled = false; migrateButton.disabled = false; }
            });
        } catch (error) { showMessage(`迁移检查失败：${(error as Error).message}`, 7000, 'error'); }
        finally { migrateButton.disabled = !canRetry; }
      });
      maintenanceActions.appendChild(migrateButton);

      const upgradeNotesButton = document.createElement('button');
      upgradeNotesButton.className = 'things-settings__action-button';
      upgradeNotesButton.textContent = '将备注迁入数据库';
      upgradeNotesButton.hidden = this.store.storage.mode !== 'database' || this.store.storage.notesInDatabase;
      upgradeNotesButton.addEventListener('click', () => {
        siyuanConfirm('将备注迁入数据库',
          '将先备份当前数据，再将备注文字和图片写入对应记录，并添加今天、计划、随时、某天、日志等视图。<br><br>逐项核对通过后才切换；原备注文档保留为迁移备份，切换后请在 Things 或数据库中编辑备注。迁移期间请暂停其他设备上的 Things 编辑。',
          async confirmation => {
            confirmation.destroy();
            upgradeNotesButton.disabled = true;
            dataButton.disabled = true;
            const stages: Record<string, string> = { backup: '正在备份当前备注…', columns: '正在准备备注和图片字段…',
              copying: '正在迁入备注和图片…', verifying: '正在逐项核对备注…', activating: '正在切换备注数据源…',
              views: '正在创建任务视图…', done: '备注迁移完成' };
            try {
              await this.store.storage.upgradeNotes(stage => { storageStatus.textContent = stages[stage] || stage; });
              await this.store.loadAll();
              storageStatus.textContent = '数据存储：思源原生数据库（含备注和图片）。原备注文档和迁移备份已保留。';
              upgradeNotesButton.hidden = true;
              if (this.dockElement) this.updateCounts(this.dockElement);
              showMessage('备注和图片已存入数据库，任务视图已创建。', 6000);
            } catch (error) {
              storageStatus.textContent = this.store.storage.notesInDatabase
                ? '备注已切换到数据库，后续步骤未完成；请重新加载 Things 完成核对。'
                : '备注升级尚未完成，原文档已保留；请重新加载 Things 后核对并重试。';
              showMessage(`备注升级未完成：${(error as Error).message}`, 10000, 'error');
            } finally { upgradeNotesButton.disabled = false; dataButton.disabled = false; }
          });
      });
      maintenanceActions.appendChild(upgradeNotesButton);

      const resetButton = document.createElement("button");
      resetButton.className = "things-settings__action-button things-settings__action-button--danger";
      resetButton.textContent = "重置 Things";
      resetButton.title = "清空 Things 的任务、分类、提醒、AI 会话和设置";
      resetButton.addEventListener("click", () => {
        const taskStats = this.store.tasks.getStorageStats();
        const entityCount = this.store.projects.count + this.store.areas.count + this.store.tags.count;
        siyuanConfirm(
          "清空 Things 数据",
          `即将清空 ${taskStats.active + taskStats.archived} 条任务记录和 ${entityCount} 个项目、区域或标签，并恢复默认设置。<br><br>${this.store.storage.mode === 'database'
            ? '原生备注文档和回收历史仍会保留，已清空的当前数据无法直接撤销。'
            : '此操作不会删除思源笔记，但无法撤销。'}`,
          async (confirmDialog) => {
            confirmDialog.destroy();
            resetButton.disabled = true;
            resetButton.textContent = "正在重置…";
            try {
              await this.store.clearAll();
              await this.reminderService.clearHistory();
              resetAiChat();
              await this.settingUtils.resetToDefaults();
              this.thingsApp?.$set?.({ aiEnabled: true });
              window.dispatchEvent(new Event("things-ai-config-change"));
              if (this.isMobileFrontend) {
                this.mobileApp?.refresh?.();
              } else if (this.dockElement) {
                this.renderDock(this.dockElement);
                this.setActive(this.dockElement, "today");
              }
              await this.openThingsTab("today");
              dialog.destroy();
              showMessage("Things 已清空并恢复默认设置", 4000);
            } catch (error) {
              console.error("[Things] Reset failed:", error);
              resetButton.disabled = false;
              resetButton.textContent = "重置 Things";
              showMessage("重置失败，请查看开发者控制台", 5000, "error");
            }
          },
        );
      });
      const bugLink = document.createElement("a");
      bugLink.href = "https://github.com/chengslog/siyuan-things/issues/new?labels=bug&title=%5BBug%5D%20";
      bugLink.target = "_blank";
      bugLink.rel = "noopener noreferrer";
      bugLink.className = "things-settings__action-button";
      bugLink.textContent = "Bug 反馈";
      const dataOperationsTitle = document.createElement('h4');
      dataOperationsTitle.className = 'things-settings__data-heading';
      dataOperationsTitle.textContent = '数据操作';
      const dataOperationsRow = document.createElement('div');
      dataOperationsRow.className = 'things-settings__feature-row things-settings__data-operation-row';
      dataOperationsRow.append(dataOperationsTitle, maintenanceActions);
      maintenanceSection.appendChild(dataOperationsRow);
      const dangerZone = document.createElement('div');
      dangerZone.className = 'things-settings__danger-zone';
      const dangerTitle = document.createElement('h4');
      dangerTitle.className = 'things-settings__data-heading';
      dangerTitle.textContent = '重置数据';
      const dangerDescription = document.createElement('p');
      dangerDescription.className = 'things-settings__section-desc';
      dangerDescription.textContent = '清空 Things 任务与分类并恢复默认设置。执行前仍需单独确认。';
      const dangerCopy = document.createElement('div');
      dangerCopy.className = 'things-settings__feature-copy';
      dangerCopy.append(dangerTitle, dangerDescription);
      dangerZone.classList.add('things-settings__feature-row');
      dangerZone.append(dangerCopy, resetButton);
      maintenanceSection.appendChild(dangerZone);

      const updatesSection = document.createElement('section');
      updatesSection.className = 'things-settings__section';
      const updatesTitle = document.createElement('div');
      updatesTitle.className = 'things-settings__category-title';
      updatesTitle.textContent = '同步与更新';
      updatesSection.appendChild(updatesTitle);
      if (githubUpdateSection) updatesSection.appendChild(githubUpdateSection);
      updatesSection.appendChild(syncSection);

      const agentSection = document.createElement('section');
      agentSection.className = 'things-settings__section';
      const agentTitle = document.createElement('div');
      agentTitle.className = 'things-settings__category-title';
      agentTitle.textContent = '外部智能体（Codex / MCP / Skill）';
      const agentDesc = document.createElement('p');
      agentDesc.className = 'things-settings__section-desc';
      agentDesc.textContent = '允许 Codex、Claude Code 等外部智能体查询、提议新待办、修改和完成 Things 任务（新建请到今天页确认）（不含删除），写入后自动实时刷新界面。';
      const agentStatus = document.createElement('p');
      agentStatus.className = 'things-settings__section-desc';
      agentStatus.textContent = '正在检测内核接口状态…';

      const pluginName = this.name || 'siyuan-things';
      const baseUrl = agentBaseUrl(window.location.origin);
      const readApiToken = (): string => {
        const token = (window as any)?.siyuan?.config?.api?.token;
        return typeof token === 'string' ? token.trim() : '';
      };
      const copyWithFeedback = async (text: string, feedback: string) => {
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
          showMessage(feedback, 5000);
        } catch (error) {
          showMessage(`复制失败：${(error as Error).message}`, 5000, 'error');
        }
      };

      const stripControl = (s: string) => s.replace(/[\r\n\0]/g, '');
      const shQuote = (s: string) => `'${stripControl(s).replace(/'/g, "'\\''")}'`;
      const isNonLoopbackHttp = (() => {
        try {
          const parsed = new URL(baseUrl);
          return parsed.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase());
        } catch {
          return false;
        }
      })();
      if (isNonLoopbackHttp) {
        agentDesc.textContent += '（注意：当前地址为非本机 HTTP，远程使用请改用 HTTPS 以保护 API Token。）';
      }

      const oneClickCopyRow = document.createElement('div');
      oneClickCopyRow.className = 'things-settings__feature-row';
      const oneClickCopyInfo = document.createElement('div');
      oneClickCopyInfo.className = 'things-settings__feature-copy';
      const oneClickTitle = document.createElement('h4');
      oneClickTitle.className = 'things-settings__data-heading';
      oneClickTitle.textContent = '一键安装 Codex Skill + MCP';
      const oneClickDesc = document.createElement('p');
      oneClickDesc.className = 'things-settings__section-desc';
      oneClickDesc.textContent = '复制命令后在终端运行，即可安装 Skill 并更新 Codex 的 Things MCP 配置。命令自动包含当前思源 API Token，请勿分享。';
      oneClickCopyInfo.append(oneClickTitle, oneClickDesc);

      const oneClickActions = document.createElement('div');
      oneClickActions.className = 'things-settings__inline-actions';
      const copyWinBtn = document.createElement('button');
      copyWinBtn.type = 'button';
      copyWinBtn.className = 'things-settings__action-button things-settings__action-button--primary';
      copyWinBtn.textContent = '复制 Windows 命令';
      copyWinBtn.addEventListener('click', async () => {
        let token = readApiToken();
        if (!token) {
          try {
            const response = await fetch('/api/system/getConf', {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
            });
            const value = response.ok && (await response.json())?.data?.conf?.api?.token;
            if (typeof value === 'string') token = value.trim();
          } catch { /* PowerShell prompts if the host cannot supply a token. */ }
        }
        await copyWithFeedback(windowsInstallCommand(baseUrl, pluginName, token), token
          ? '命令已复制，直接在 PowerShell 运行即可。含 API Token，请勿分享'
          : '未能自动读取 Token，运行命令后请按提示输入思源 API Token');
      });
      const copyUnixBtn = document.createElement('button');
      copyUnixBtn.type = 'button';
      copyUnixBtn.className = 'things-settings__action-button';
      copyUnixBtn.textContent = '复制 macOS/Linux 命令';
      copyUnixBtn.addEventListener('click', () => {
        const token = readApiToken();
        const usedToken = token || '<你的思源API_Token>';
        const installUrl = `${baseUrl}/plugin/private/${pluginName}/install.sh`;
        const cmd = `curl -fsSL -H ${shQuote(`Authorization: Token ${usedToken}`)} ${shQuote(installUrl)} | bash -s -- ${shQuote(baseUrl)} ${shQuote(usedToken)}`;
        void copyWithFeedback(cmd, token ? 'macOS/Linux 安装命令已复制，含 API Token，请勿分享' : '请将命令中的占位符替换为思源 API Token');
      });
      oneClickActions.append(copyWinBtn, copyUnixBtn);
      oneClickCopyRow.append(oneClickCopyInfo, oneClickActions);

      const manualRow = document.createElement('div');
      manualRow.className = 'things-settings__feature-row';
      const manualInfo = document.createElement('div');
      manualInfo.className = 'things-settings__feature-copy';
      const manualTitle = document.createElement('h4');
      manualTitle.className = 'things-settings__data-heading';
      manualTitle.textContent = '手动配置与离线导出';
      const manualDesc = document.createElement('p');
      manualDesc.className = 'things-settings__section-desc';
      manualDesc.textContent = `MCP 地址：${baseUrl}/plugin/private/${pluginName}/mcp（需携带思源 API Token）`;
      manualInfo.append(manualTitle, manualDesc);

      const manualActions = document.createElement('div');
      manualActions.className = 'things-settings__inline-actions';
      const copyTomlBtn = document.createElement('button');
      copyTomlBtn.type = 'button';
      copyTomlBtn.className = 'things-settings__action-button';
      copyTomlBtn.textContent = '复制 MCP 配置';
      copyTomlBtn.addEventListener('click', () => {
        const token = readApiToken();
        const escToml = (v: string) => stripControl(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const usedToken = escToml(token || '<你的思源API_Token>');
        const safeUrl = escToml(`${baseUrl}/plugin/private/${pluginName}/mcp`);
        const toml = `[mcp_servers.siyuan-things]\nurl = "${safeUrl}"\nhttp_headers = { Authorization = "Token ${usedToken}" }\n`;
        void copyWithFeedback(toml, token ? 'MCP 配置已复制，含 API Token，请勿分享' : '请将配置中的占位符替换为思源 API Token');
      });
      const downloadSkillBtn = document.createElement('button');
      downloadSkillBtn.type = 'button';
      downloadSkillBtn.className = 'things-settings__action-button';
      downloadSkillBtn.textContent = '下载 SKILL.md';
      downloadSkillBtn.addEventListener('click', () => {
        const blob = new Blob([CODEX_SKILL_MARKDOWN], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'SKILL.md';
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        showMessage('已下载 SKILL.md');
      });
      manualActions.append(copyTomlBtn, downloadSkillBtn);
      manualRow.append(manualInfo, manualActions);

      agentSection.append(agentTitle, agentDesc, agentStatus, oneClickCopyRow, manualRow);
      void (async () => {
        try {
          const call = this.kernel?.rpc?.call?.getAgentStatus;
          if (!call) {
            agentStatus.textContent = '当前环境未检测到内核插件运行；请确认思源版本 ≥ 3.8.8 并重启思源后生效。';
            return;
          }
          const info = await call();
          const modeLabel = info?.storage?.mode === 'database' ? '原生数据库' : '本地文件';
          const capCount = Array.isArray(info?.registeredCapabilities) ? info.registeredCapabilities.length : 0;
          agentStatus.textContent = `状态：运行中（${modeLabel}，已开放目标与草稿接口${capCount ? `，思源内置 Agent 已注册 ${capCount} 项能力` : ''}）。`;
        } catch {
          agentStatus.textContent = '内核插件尚未就绪；如刚更新插件，请重启思源笔记使新版内核生效。';
        }
      })();

      const supportSection = document.createElement('section');
      supportSection.className = 'things-settings__section';
      const supportTitle = document.createElement('div');
      supportTitle.className = 'things-settings__category-title';
      supportTitle.textContent = '支持与反馈';
      const supportDescription = document.createElement('p');
      supportDescription.className = 'things-settings__section-desc';
      supportDescription.textContent = '反馈请附版本、复现步骤与截图；更新失败时可复制错误窗口的排查信息。';
      const supportActions = document.createElement('div');
      supportActions.className = 'things-settings__inline-actions';
      supportActions.appendChild(bugLink);
      const supportRow = document.createElement('div');
      supportRow.className = 'things-settings__feature-row';
      const supportCopy = document.createElement('div');
      supportCopy.className = 'things-settings__feature-copy';
      supportCopy.append(supportTitle, supportDescription);
      supportRow.append(supportCopy, supportActions);
      supportSection.appendChild(supportRow);

      const layout = document.createElement('div');
      layout.className = 'things-settings__layout';
      const navigation = document.createElement('nav');
      navigation.className = 'things-settings__tabs';
      navigation.setAttribute('role', 'tablist');
      navigation.setAttribute('aria-label', '设置分类');
      navigation.setAttribute('aria-orientation', 'vertical');
      const content = document.createElement('div');
      content.className = 'things-settings__content';
      layout.append(navigation, content);

      const footer = document.createElement('footer');
      footer.className = 'things-settings__footer';
      const version = document.createElement('span');
      version.className = 'things-settings__version';
      version.textContent = `v${__PLUGIN_VERSION__}`;
      const footerActions = document.createElement('div');
      footerActions.className = 'things-settings__actions';
      const closeButton = document.createElement('button');
      closeButton.type = 'button';
      closeButton.className = 'things-settings__action-button things-settings__action-button--primary';
      closeButton.textContent = '关闭';
      closeButton.addEventListener('click', () => dialog.destroy());
      const pageActions = (
        onSave: () => Promise<void>,
        controls: Array<HTMLElement | undefined>,
      ) => {
        const group = document.createElement('div');
        group.className = 'things-settings__footer-actions';
        const cancel = document.createElement('button');
        cancel.type = 'button'; cancel.className = 'things-settings__action-button'; cancel.textContent = '取消';
        cancel.addEventListener('click', () => dialog.destroy());
        const save = document.createElement('button');
        save.type = 'button'; save.className = 'things-settings__action-button things-settings__action-button--primary'; save.textContent = '保存';
        save.addEventListener('click', async () => {
          if (save.disabled) return;
          save.disabled = true; cancel.disabled = true;
          const enabled = controls.filter(control => control && !(control as HTMLInputElement).disabled) as HTMLInputElement[];
          enabled.forEach(control => { control.disabled = true; });
          try { await onSave(); }
          catch (error) { showMessage((error as Error).message, 6500, 'error'); }
          finally { save.disabled = false; cancel.disabled = false; enabled.forEach(control => { control.disabled = false; }); }
        });
        group.append(cancel, save);
        return group;
      };
      const generalActions = pageActions(async () => {
        if (defaultViewEl) generalDraft.set(defaultViewKey, (defaultViewEl as HTMLSelectElement).value);
        if (tabFollowEl) generalDraft.set(tabFollowKey, tabFollowEl.checked);
        if (aiEnabledEl) generalDraft.set(aiEnabledKey, aiEnabledEl.checked);
        try {
          const changes = await generalDraft.save();
          this.thingsApp?.$set?.({ aiEnabled: this.settingUtils.get('aiEnabled') !== false });
          generalNotice.textContent = '本页设置已保存。';
          if (changes.defaultView !== undefined && changes.defaultView !== 'none') {
            const updated = await this.ensureCloseTabsOnStart();
            generalNotice.textContent = updated ? '本页设置已保存，思源启动行为已同步更新。'
              : 'Things 设置已保存；思源启动行为未能更新，请在思源设置中核对。';
          }
        } catch (error) {
          generalNotice.textContent = '保存失败，未保存的修改仍保留在本页。';
          throw error;
        }
      }, [defaultViewEl, tabFollowEl, aiEnabledEl]);
      const updatesActions = pageActions(async () => {
        if (githubUpdateEl) updatesDraft.set(githubUpdateKey, githubUpdateEl.checked);
        const wantedIgnore = syncToggle.checked;
        const previousIgnore = savedSyncIgnored;
        let preferencesSaved = false;
        try {
          await updatesDraft.save();
          preferencesSaved = true;
          if (previousIgnore !== undefined && wantedIgnore !== previousIgnore) {
            await setThingsSyncIgnored(wantedIgnore, fetch, previousIgnore);
            savedSyncIgnored = wantedIgnore;
          }
          syncStatus.textContent = previousIgnore === undefined
            ? '自动更新设置已保存。同步规则尚未读取，未作修改。'
            : wantedIgnore ? '本页设置已保存，Things 插件程序已排除同步。'
            : '本页设置已保存，Things 专用忽略规则已移除；请在思源中执行一次同步。';
        } catch (error) {
          syncStatus.textContent = preferencesSaved
            ? '自动更新设置已保存；同步忽略规则保存失败，请重试。'
            : '本页设置保存失败，未保存的修改仍保留在本页。';
          throw error;
        }
      }, [githubUpdateEl, syncToggle]);
      footerActions.append(generalActions, aiView.authActions, aiView.apiActions, updatesActions, closeButton);
      footer.append(version, footerActions);

      const changelogSection = document.createElement('section');
      changelogSection.className = 'things-settings__section things-settings__changelog b3-typography';
      const categories = [
        { key: 'general', title: '通用设置', panel: generalSection, actions: generalActions },
        { key: 'auth', title: '账号授权', panel: aiView.authPanel, actions: aiView.authActions },
        { key: 'api', title: 'API 设置', panel: aiView.apiPanel, actions: aiView.apiActions },
        { key: 'agent', title: '外部智能体', panel: agentSection },
        { key: 'updates', title: '同步与更新', panel: updatesSection, actions: updatesActions },
        { key: 'changelog', title: '更新日志', panel: changelogSection },
        { key: 'data', title: '数据管理', panel: maintenanceSection },
        { key: 'support', title: '支持与反馈', panel: supportSection },
      ];
      const buttons: HTMLButtonElement[] = [];
      const selectCategory = (key: string) => {
        this.settingsCategory = key;
        closeButton.hidden = !!categories.find(category => category.key === key)?.actions;
        if (key === 'changelog' && !changelogSection.hasChildNodes()) {
          changelogSection.innerHTML = renderMarkdown(__PLUGIN_CHANGELOG__);
        }
        categories.forEach((category, index) => {
          const selected = category.key === key;
          category.panel.hidden = !selected;
          category.actions?.toggleAttribute('hidden', !selected);
          buttons[index].setAttribute('aria-selected', String(selected));
          buttons[index].tabIndex = selected ? 0 : -1;
        });
      };
      const instanceId = `things-settings-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      categories.forEach((category, index) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'things-settings__tab';
        tab.textContent = category.title;
        tab.id = `${instanceId}-tab-${category.key}`;
        tab.setAttribute('role', 'tab');
        category.panel.id = `${instanceId}-panel-${category.key}`;
        category.panel.classList.add('things-settings__panel');
        category.panel.setAttribute('role', 'tabpanel');
        category.panel.setAttribute('aria-labelledby', tab.id);
        category.panel.tabIndex = 0;
        tab.setAttribute('aria-controls', category.panel.id);
        tab.addEventListener('click', () => selectCategory(category.key));
        tab.addEventListener('keydown', event => {
          let next: number;
          if (event.key === 'ArrowDown') next = (index + 1) % categories.length;
          else if (event.key === 'ArrowUp') next = (index - 1 + categories.length) % categories.length;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = categories.length - 1;
          else return;
          event.preventDefault();
          selectCategory(categories[next].key);
          buttons[next].focus();
        });
        buttons.push(tab);
        navigation.appendChild(tab);
        content.appendChild(category.panel);
      });
      selectCategory(categories.some(category => category.key === this.settingsCategory) ? this.settingsCategory : 'general');
      settingsEl.replaceChildren(layout, footer);

    }
  }
}
