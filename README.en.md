# SiYuan Things

[简体中文](./README.md)

![SiYuan Things overview](./asset/overview.jpg)

A Things-inspired GTD task manager for SiYuan Note. It provides Inbox, Today, Upcoming, Anytime, Someday, Log, projects, areas, headings, tags, checklists, dates, deadlines, reminders, and an AI task assistant.

## Feature overview

| Capability | Description |
| --- | --- |
| **GTD workflow** | Manage the task lifecycle with Inbox, Today, Upcoming, Anytime, Someday, and Log. |
| **Projects and organization** | Organize work with projects, areas, reorderable and collapsible headings, and tags; filter an area's active and completed tasks with project chips. |
| **Dates and reminders** | Set start dates and times, deadlines, reminders, and Someday tasks. |
| **Recurring tasks** | Repeat daily, on weekdays, weekly, monthly, or yearly; completing a task creates its next occurrence. |
| **Task details** | Add notes (Markdown rendering with image preview) and checklists, and copy a task's complete data as Markdown with one click. |
| **Quick Find** | Search titles, notes, checklists, assignments, tags, statuses, and dates directly in the task list. |
| **AI task assistant** | Create, search, summarize, update, and delete tasks through a continuous conversation. |
| **Theme and layout** | Follows SiYuan's light and dark themes with consistent cards across the sidebar, task list, and AI panel. |
| **Tab–sidebar following** | Optionally activate and locate the matching sidebar when a document or Things tab is clicked. |
| **Direct GitHub updates** | Optionally bypass the Marketplace download channel, check stable releases from the official Things repository, verify the archive, and hand it to SiYuan for installation. |
| **Safer operations** | Preview destructive operations such as deletion before confirmation. |
| **Native databases** | Fresh installations create a Things data center automatically; existing users can preview, back up, and migrate their data. |
| **Mobile task management** | Dedicated navigation and task pages, touch sorting, and bottom sheets for task properties, with layouts for long titles, notes, and checklists. |

## AI task assistant

Use natural language such as:

> Schedule a product review for 9:00 tomorrow morning and break down the preparation tasks.

> What tasks are in Upcoming?

> Find possible duplicate tasks and suggest which ones to keep.

If the assistant reports that the response reached the output limit, create tasks in smaller batches or break down one task at a time.

The AI assistant supports follow-up conversations, so you can refine the current draft or operate on tasks found in the previous response. Generated tasks stay with their conversation round: pending tasks in the current round open by default, older rounds collapse automatically, and added tasks show their project, area, or Inbox destination. Ambiguous create-or-search requests also provide one-click choices. AI is optional and requires an OpenAI-compatible service.

You can also drag Inbox, Today, Upcoming, Anytime, Someday, Logbook, or a specific project, area, or tag from the sidebar into the AI composer. You do not need to grab a precise handle: dropping in the composer adds a temporary constraint chip, while dragging within the sidebar continues to reorder items. Projects and areas replace each other, multiple tags can be combined, and the chips clear after sending.

## What's new in 2.0

Project notes define the goal and project headings define stages. Progress rings update as tasks are completed or reopened. Preview stage tasks before scheduling them for Today.

**Breaking change.** External task creation via `things_create_task` or `POST /api/v1/tasks` now creates a draft. HTTP 202 means pending approval. Keep the draft ID, ask the user to confirm selected items under Today → Pending plans, then check `savedIds` and fetch each saved task. Existing tasks require no conversion. Restart SiYuan, run the new installation command under Things Settings → External Agents to update both Skill copies, restart Codex and reconnect MCP.

Select a project, area, or tag to filter Inbox, Today, Upcoming, Anytime, Someday, or Logbook. Select it again to clear the filter. On desktop, drag the divider to resize the AI panel or double-click to restore the automatic layout.

Open Things Settings → External Agents to install the Codex Skill and configure MCP. The tools can find, propose, edit, complete, and reopen tasks, as well as create projects and tags. They do not support deletion. The installation command and MCP configuration may contain your SiYuan API token. Use them only on trusted devices and keep them private. See the [integration guide in Chinese](./docs/agent-integration.zh-CN.md).

## Requirements

- SiYuan Note 3.8.8 or later.
- An OpenAI-compatible AI service is optional and only required for AI features.

## Installation

### Marketplace

After the plugin is listed, search for `Things` under **Marketplace → Plugins** in SiYuan.

### Manual installation

Download `package.zip` from GitHub Releases, extract it to `<SiYuan workspace>/data/plugins/siyuan-things/`, then restart SiYuan or reload the plugin.

## Basic usage

- Open Things from the SiYuan dock.
- Use Inbox, Today, Upcoming, Anytime, Someday, and Log to manage the task lifecycle.
- In an area, use the project chips below the title to filter the whole task page. In project and tag details, clicking `+` opens the new-task card near the current reading position. Project headings can be reordered and collapsed, while Completed stays fixed at the bottom.
- Set projects, areas, tags, dates, deadlines, reminders, recurrence, notes, and checklists on task cards, or copy a complete task as Markdown.
- Use natural language in the AI panel to create, find, update, or delete tasks. Minimize the panel to an AI button when you need more room for the task list, then click it again to restore the current conversation. Deletions require confirmation.
- Click `Things Task Manager` in SiYuan's plugin menu to open settings directly. The Things Dock activates an existing Things tab without resetting its view or search, or opens Today when no tab exists. With **Follow tabs in sidebar** enabled, the document-tree Dock returns to the most recently used document, and clicking a document tab also opens and locates it in the tree. This linkage can be disabled in settings.
- If the Marketplace download channel is temporarily unavailable, enable and save **Update automatically from GitHub**, or click the refresh icon beside that setting. Startup checks ask before installing; manual checks keep Settings open and use a dedicated card for download, verification, installation, reload progress, cancellation, and retry. After a successful update, **Reopen Things** closes the stale tab, loads the new instance, and restores the sidebar instead of silently replacing the plugin.

Open Things Settings from the single button at the bottom of the sidebar. Actions sit beside the heading for the feature they affect: Test Connection belongs to the API Settings heading, while provider selection remains a form field. Descriptions use the full row below the heading.

## Local development

Task creation uses a compact saving status and retains failed submissions for retry. Deletion updates the list immediately while persistence is confirmed; rejected writes restore the last confirmed view and report the error.

Databases with native rich-text note columns automatically use incremental task saves: only necessary tables are refreshed and changed records written, task/checklist insertion is batched, and empty notes avoid multi-step writes. Startup, sync, structural changes and recovery retain full validation; legacy note documents keep their compatibility path.

Settings uses a fixed-size dialog with category navigation on the left and independently scrolling content on the right. General, Account Authorization, API Settings, External Agents, Sync and Updates, Changelog, Data Management, and Support have their own panels. The version stays at the bottom left. Configuration panels show Cancel/Save. External Agents, Changelog, Data Management and Support show Close. Save commits only the current category, switching categories retains drafts, and closing/cancelling discards unsaved edits. Saving an account/API page activates that AI method. Login, refresh, connection tests, update checks, feedback and data actions stay beside their related content and execute immediately; cancelling settings does not undo them.

Account authorization supports ChatGPT device login and existing local Codex login on Windows with the official Codex desktop app installed. ChatGPT uses a separate local profile; credentials are never copied from Codex or saved in synced plugin configuration. Local Codex mode keeps its existing model configuration. ChatGPT supports available-model discovery and supported reasoning efforts. Browser/NAS ChatGPT uses the existing Investment Journal companion service at the same-origin `/investment-ai/v1/` path; that service must already be deployed. API presets include DeepSeek, OpenAI, Qwen, a custom compatible endpoint, and SiYuan configuration. Keys are not copied between providers.

Account conversations follow the existing Things task preview/confirmation workflow. Local calls use an isolated read-only temporary workspace with command, file and app tools disabled. The account bridge is adapted from Investment Journal under MIT; see `third-party/investment-ai-LICENSE.txt`.

Settings → Sync and Updates includes **Ignore Things plugin program sync**. Turn it off to remove Things-specific package exclusions, then run SiYuan sync. This preserves rules for other directories and does not control task or settings data. Broader exclusions and development symlinks can still prevent package synchronization.

If a GitHub update fails, expand or copy the diagnostic information in the error dialog. Include it with a screenshot, operating system, whether a proxy is used, and whether another network works. The report contains request stages, versions, HTTP status, rate-limit metadata and GitHub request IDs; it does not copy raw response bodies, IP addresses, credentials or tasks.

```bash
pnpm install
pnpm test
pnpm run build
```

Copy the contents of `dist/` to `<SiYuan workspace>/data/plugins/siyuan-things/`, then restart SiYuan or reload the plugin.

When developing in a workspace with sync enabled, add `plugins/siyuan-things/**/*` to `<SiYuan workspace>/data/.siyuan/syncignore` so repeated build deployments do not enter sync or trigger plugin reloads. Do not exclude `storage/petal/siyuan-things`; task and settings data should continue to follow the workspace sync configuration.

Releases follow the project's [versioning policy](./docs/versioning.md): starting with `1.0.0`, compatible fixes increment the patch version, compatible features increment the minor version, and breaking changes increment the major version.

## AI configuration and privacy

The plugin can reuse the AI provider configured in SiYuan (the model picker is grouped by provider and follows the model currently selected in SiYuan's AI settings), or use a custom OpenAI-compatible endpoint, API key, and model name from the plugin settings. The **Enable AI** switch expands or collapses the provider and custom endpoint configuration as one section.

Task context required to answer a query is sent to the selected AI provider. The plugin does not include an AI account or proxy service. Review the privacy and retention policy of your selected provider before enabling AI features.

- When AI is disabled, the plugin does not proactively send task content to an AI provider.
- When AI is enabled, your message and the task titles, dates, assignments, tags, notes, and checklists needed for the request may be sent to the selected provider.
- API keys are stored in this workspace's plugin settings data. Protect them through your OS and workspace access controls.
- The plugin contains no author-operated analytics, advertising, or proxy service.

## Data and sync

Fresh installations first discover existing Things databases and legacy JSON/IndexedDB data. Only when none exists, they reuse or create the shared notebook named 数据库 and create a separate Things data center with seven tables at its root. Tasks, projects, areas, tags, headings, and recovery history live in these tables. Notes use each record's rich text field, with images in the same row's **Notes images** asset column. Internal columns are hidden initially. Restarting reuses the same databases, and interrupted initialization can resume.

Find the databases under **数据库 → Things 数据中心** in the document tree, or use **Open data center** in the maintenance section of Things Settings. Mobile and desktop use the same storage implementation. Installing `package.zip` updates the plugin only; existing database documents and their binding information must sync through the same SiYuan workspace.

Tasks share one table with native Inbox, Today, Upcoming, Anytime, Someday, and Logbook views. Relative date filters change with the current day. Editing through Things or the native database updates the same business records.

Existing data stays on its current source until you migrate it. In Things Settings, use **Check migration data**, review the counts and warnings, and then choose **Back up and migrate**. The plugin saves an original backup, creates the databases, and verifies every imported field before switching sources. Original files remain available. The backup is at `data/storage/petal/siyuan-things/things-storage-original-v1.json` in the workspace. After migration, use the latest native records; switching directly to old files would discard later changes.

Settings, AI configuration, reminder history, and recovery journals remain in the plugin data directory. Sync follows the workspace configuration. Edit Things on one device at a time and finish synchronization before switching devices. Native edits are read on startup, window focus, and periodic refresh; refresh is delayed during card editing, and conflicting drafts are retained.

Reinstallation and new devices recover a unique existing center using persistent document/database/column IDs and a validated plugin identity marker. Legacy centers require all seven schemas and relation targets to match before a marker is added. Renaming or moving a center repairs both connection files. Multiple centers or same-name notebooks require one explicit choice; nothing is merged or deleted. Refresh also recognizes a database connection delivered after legacy-mode startup.

Use **Move into database notebook** in Data Management for an explicit relocation. It exports a native backup, journals progress, moves the existing subtree, verifies every table and block, then repairs the connection. IDs, attachments, original notebooks and backups remain intact. Interrupted operations resume without reimporting old data. Unavailable/closed notebooks, incomplete schemas and failed boot synchronization block empty-database creation. Web Locks coordinate browser windows; cross-client duplicates are detected and require a choice rather than automatic deletion.

Existing native databases whose notes still use separate documents can use **Move notes into the database** in Things settings. The upgrade saves `things-notes-original-v1.json`, verifies text and images, and then switches the note source. Original note documents remain as migration backups. An interrupted upgrade can resume; business writes are paused until it completes.

Completing a recurring task in a native table creates its next occurrence and checklist tree without replaying it on restart. Imported completed history is not replayed. While the plugin is closed, transient intermediate changes are not observed; the last observed state is processed when it runs again. Rich notes support common text formatting, lists, quotes, code, and math; images use the row's asset column and appear in the plugin preview. Rich cell contents do not have independent document block identities, so references to old note documents still point to the retained backups. Unsupported structures are rejected before saving. Tag deletion updates current and archived references while native recovery snapshots retain their historical content.

## Compatibility and feedback

- Requires SiYuan Note 3.8.8 or later.
- Development and validation currently focus on Windows desktop. Compatibility reports for other declared platforms are welcome.
- Mobile layouts have been checked at phone and iPad browser sizes. On-device iPhone/iPad keyboard and back-gesture behavior has not yet been verified.
- Open Things Settings → Changelog to see features and bug fixes grouped by date. The current version appears at the bottom left of Settings.
- The plugin settings page provides a dedicated Support and Feedback section.
- Report problems through [GitHub Issues](https://github.com/chengslog/siyuan-things/issues) with the SiYuan version, plugin version, reproduction steps, and safe screenshots. Never include API keys or private task content.

## License

[MIT](./LICENSE)
