import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { IShipItUI, TaskCompletion } from './types';
import { getTaskStatsAsync, getNextTaskAsync, getAllTasksAsync, getAllUserStoriesAsync, getPrdPath } from './fileUtils';
import { getModelSettings, updateModelSetting } from './config';
import { getCopilotService } from './copilotSdk';
import { getSidebarHtml } from './sidebarHtml';
import { log } from './logger';

const commands = new Map([
    ['start', 'shipit.start'],
    ['stop', 'shipit.stop'],
    ['pause', 'shipit.pause'],
    ['resume', 'shipit.resume'],
    ['next', 'shipit.next'],
    ['generatePrd', 'shipit.generatePrd'],
    ['createManualPrd', 'shipit.createManualPrd'],
    ['generateUserStories', 'shipit.generateUserStories'],
    ['generateAllUserStories', 'shipit.generateAllUserStories'],
    ['viewLogs', 'shipit.viewLogs']
]);

export class ShipItSidebarProvider implements vscode.WebviewViewProvider, IShipItUI {
    public static readonly viewType = 'shipit.sidebar';

    private _view?: vscode.WebviewView;
    private _status = 'idle';
    private _iteration = 0;
    private _currentTask = '';
    private _activeTaskDescription = '';
    private _activeUserStory = '';
    private _countdown = 0;
    private _history: TaskCompletion[] = [];
    private _logs: string[] = [];
    private _sessionStartTime = 0;
    private _pendingTasks = 0;
    private _isPrdGenerating = false;
    private _settingsRequest = 0;
    private _refreshRequest = 0;

    constructor(private readonly _extensionUri: vscode.Uri) {}

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void {
        this._view = webviewView;
        const mediaUri = vscode.Uri.joinPath(this._extensionUri, 'media');
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [mediaUri]
        };
        webviewView.webview.html = getSidebarHtml({
            nonce: randomBytes(16).toString('hex'),
            cspSource: webviewView.webview.cspSource,
            styleUri: webviewView.webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'sidebar.css')).toString(),
            scriptUri: webviewView.webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'sidebar.js')).toString()
        });

        const messages = webviewView.webview.onDidReceiveMessage(async (data: unknown) => {
            if (!data || typeof data !== 'object' || !('type' in data) || typeof data.type !== 'string') {
                return;
            }
            try {
                const command = commands.get(data.type);
                if (command) {
                    if (data.type === 'generateUserStories') {
                        if (!('taskDescription' in data) || typeof data.taskDescription !== 'string' || !data.taskDescription.trim()) {
                            throw new Error('Choose a task before generating user stories.');
                        }
                        await vscode.commands.executeCommand(command, data.taskDescription);
                    } else {
                        await vscode.commands.executeCommand(command);
                    }
                } else {
                    switch (data.type) {
                        case 'openPrd':
                            await this._openPrdFile();
                            break;
                        case 'refresh':
                            await this.refresh();
                            break;
                        case 'ready':
                            await Promise.all([this.refresh(), this._sendSettings()]);
                            break;
                        case 'getSettings':
                        case 'refreshModels':
                            await this._sendSettings(data.type === 'refreshModels');
                            break;
                        case 'updateModelSetting':
                            if (!('key' in data) || !('value' in data) ||
                                (data.key !== 'prdGeneration' && data.key !== 'userStoriesGeneration' && data.key !== 'taskImplementation') ||
                                typeof data.value !== 'string' || !data.value.trim()) {
                                throw new Error('Choose a valid model before saving.');
                            }
                            await updateModelSetting(data.key, data.value.trim());
                            webviewView.webview.postMessage({ type: 'modelSettingSaved', modelSettings: getModelSettings() });
                            break;
                    }
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                log(`Sidebar ${data.type} failed: ${message}`);
                this.addLog(message);
                webviewView.webview.postMessage({
                    type: 'commandError', command: data.type, message,
                    modelSettings: getModelSettings()
                });
            } finally {
                webviewView.webview.postMessage({ type: 'commandFinished', command: data.type });
            }
        });
        const settings = vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('shipit.models')) {
                webviewView.webview.postMessage({ type: 'modelSettingsChanged', modelSettings: getModelSettings() });
            }
        });
        webviewView.onDidDispose(() => {
            messages.dispose();
            settings.dispose();
            if (this._view === webviewView) {
                this._view = undefined;
                this._settingsRequest++;
                this._refreshRequest++;
            }
        });
        log('Sidebar webview resolved');
    }

    private async _openPrdFile(): Promise<void> {
        const prdPath = getPrdPath();
        if (!prdPath) {
            throw new Error('Open a workspace folder to use ShipIt.');
        }
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(prdPath));
        await vscode.window.showTextDocument(doc);
    }

    private async _sendSettings(forceRefresh = false): Promise<void> {
        const view = this._view;
        if (!view) { return; }
        const request = ++this._settingsRequest;
        view.webview.postMessage({
            type: 'settings', modelSettings: getModelSettings(), modelState: 'loading'
        });
        try {
            const availableModels = await getCopilotService().getAvailableModels(forceRefresh);
            if (request !== this._settingsRequest) { return; }
            view.webview.postMessage({
                type: 'settings', modelSettings: getModelSettings(), availableModels,
                modelState: availableModels.length ? 'ready' : 'empty'
            });
        } catch (error) {
            if (request !== this._settingsRequest) { return; }
            const message = error instanceof Error ? error.message : String(error);
            log(`Could not load Copilot models: ${message}`);
            this.addLog(`Could not load Copilot models: ${message}`);
            view.webview.postMessage({
                type: 'settings', modelSettings: getModelSettings(),
                modelState: 'error', modelError: message
            });
        }
    }

    updateStatus(status: string, iteration: number, currentTask: string, history: TaskCompletion[] = []): void {
        this._status = status;
        this._iteration = iteration;
        this._currentTask = currentTask;
        if (history.length > 0) { this._history = history; }
        this._sendUpdate();
    }

    updateCountdown(seconds: number): void {
        this._countdown = seconds;
        this._sendUpdate();
    }

    updateHistory(history: TaskCompletion[]): void {
        this._history = history;
        this._sendUpdate();
    }

    updateSessionTiming(startTime: number, taskHistory: TaskCompletion[], pendingTasks: number): void {
        this._sessionStartTime = startTime;
        this._pendingTasks = pendingTasks;
        this._history = taskHistory;
        this._sendUpdate();
    }

    async updateStats(): Promise<void> {
        await this.refresh();
    }

    async refresh(): Promise<void> {
        const request = ++this._refreshRequest;
        const [stats, tasks, nextTask, userStories] = await Promise.all([
            getTaskStatsAsync(), getAllTasksAsync(), getNextTaskAsync(), getAllUserStoriesAsync()
        ]);
        if (request !== this._refreshRequest) { return; }
        this._pendingTasks = stats.pending;
        this._view?.webview.postMessage({
            ...this._getState(), type: 'fullState', stats, tasks, nextTask, userStories,
            workspaceName: vscode.workspace.workspaceFolders?.[0]?.name ?? '',
            hasWorkspace: !!vscode.workspace.workspaceFolders?.length
        });
    }

    addLog(message: string, highlight = false): void {
        const timestamp = new Date().toLocaleTimeString();
        this._logs.push(highlight ? `⭐ ${timestamp}: ${message}` : `${timestamp}: ${message}`);
        this._logs = this._logs.slice(-50);
        this._sendUpdate();
    }

    clearLogs(): void {
        this._logs = [];
        this._sendUpdate();
    }

    showPrdGenerating(): void {
        this._isPrdGenerating = true;
        this._sendUpdate();
    }

    hidePrdGenerating(): void {
        this._isPrdGenerating = false;
        this._sendUpdate();
    }

    setActiveTask(taskDescription: string): void {
        this._activeTaskDescription = taskDescription;
        this._sendUpdate();
    }

    setActiveUserStory(userStoryDescription: string): void {
        this._activeUserStory = userStoryDescription;
        this._sendUpdate();
    }

    private _getState() {
        return {
            status: this._status,
            iteration: this._iteration,
            currentTask: this._currentTask,
            activeTaskDescription: this._activeTaskDescription,
            activeUserStory: this._activeUserStory,
            countdown: this._countdown,
            history: this._history,
            logs: this._logs,
            sessionStartTime: this._sessionStartTime,
            pendingTasks: this._pendingTasks,
            isPrdGenerating: this._isPrdGenerating
        };
    }

    private _sendUpdate(): void {
        this._view?.webview.postMessage({ type: 'update', ...this._getState() });
    }
}
