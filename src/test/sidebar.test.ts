import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { ShipItSidebarProvider } from '../sidebarProvider';
import { getCopilotService } from '../copilotSdk';
import { DEFAULT_MODEL_SETTINGS } from '../types';

suite('Sidebar model feedback', () => {
    let receive: (message: unknown) => unknown;
    let messages: Array<Record<string, unknown>>;
    let disposeView: vscode.EventEmitter<void>;

    setup(() => {
        messages = [];
        disposeView = new vscode.EventEmitter<void>();
        const provider = new ShipItSidebarProvider(vscode.Uri.file(__dirname));
        const webview: vscode.Webview = {
            html: '', options: {}, cspSource: 'https://webview.test',
            asWebviewUri: uri => uri,
            onDidReceiveMessage: listener => {
                receive = listener;
                return new vscode.Disposable(() => {});
            },
            postMessage: message => {
                messages.push(message);
                return Promise.resolve(true);
            }
        };
        const view: vscode.WebviewView = {
            webview, viewType: ShipItSidebarProvider.viewType, visible: true,
            onDidDispose: disposeView.event,
            onDidChangeVisibility: () => new vscode.Disposable(() => {}),
            show() {}
        };
        provider.resolveWebviewView(view, { state: undefined }, {
            isCancellationRequested: false,
            onCancellationRequested: () => new vscode.Disposable(() => {})
        });
    });

    teardown(() => {
        disposeView.fire();
        disposeView.dispose();
        mock.restoreAll();
    });

    test('sends loading then the full catalog, preserving restricted models', async () => {
        const models = [
            { id: 'enabled', name: 'Enabled' },
            { id: 'restricted', name: 'Restricted', enabled: false, disabledReason: 'Organization policy' }
        ];
        mock.method(getCopilotService(), 'getAvailableModels', async () => models);
        await receive({ type: 'getSettings' });
        const states = messages.filter(message => message.type === 'settings');
        assert.equal(states[0].modelState, 'loading');
        assert.equal(states[1].modelState, 'ready');
        assert.deepEqual(states[1].availableModels, models);
    });

    test('refresh requests bypass SDK model cache', async () => {
        const discovery = mock.method(getCopilotService(), 'getAvailableModels', async () => []);
        await receive({ type: 'refreshModels' });
        assert.deepEqual(discovery.mock.calls[0].arguments, [true]);
        assert.equal(messages.find(message => message.modelState === 'empty')?.type, 'settings');
    });

    test('discovery failure is not reported as an empty successful catalog', async () => {
        mock.method(getCopilotService(), 'getAvailableModels', async () => { throw new Error('Authentication required'); });
        await receive({ type: 'getSettings' });
        const result = messages.find(message => message.modelState === 'error');
        assert.equal(result?.modelError, 'Authentication required');
        assert.equal(result?.availableModels, undefined);
        assert.equal(messages.some(message => message.modelState === 'empty' || message.modelState === 'ready'), false);
    });

    test('a stale discovery response cannot overwrite a newer refresh', async () => {
        let finish!: (models: Array<{ id: string; name: string }>) => void;
        let calls = 0;
        mock.method(getCopilotService(), 'getAvailableModels', async () => {
            if (++calls === 1) {
                return new Promise<Array<{ id: string; name: string }>>(resolve => { finish = resolve; });
            }
            return [{ id: 'new', name: 'New model' }];
        });
        const previous = receive({ type: 'getSettings' });
        await receive({ type: 'refreshModels' });
        finish([{ id: 'old', name: 'Old model' }]);
        await previous;
        const results = messages.filter(message => message.modelState === 'ready');
        assert.equal(results.length, 1);
        assert.deepEqual(results[0].availableModels, [{ id: 'new', name: 'New model' }]);
    });

    test('failed setting writes report the error and retain the saved selection', async () => {
        mock.method(vscode.workspace, 'getConfiguration', () => ({
            get: (key: string) => DEFAULT_MODEL_SETTINGS[key.slice('models.'.length) as keyof typeof DEFAULT_MODEL_SETTINGS],
            update: async () => { throw new Error('Settings are read-only'); },
            has: () => true,
            inspect: () => undefined
        }));
        await receive({ type: 'updateModelSetting', key: 'taskImplementation', value: 'new-model' });
        const result = messages.find(message => message.type === 'commandError');
        assert.equal(result?.message, 'Settings are read-only');
        assert.deepEqual(result?.modelSettings, DEFAULT_MODEL_SETTINGS);
        assert.equal(messages.some(message => message.type === 'modelSettingSaved'), false);
        assert.ok(messages.some(message => message.type === 'commandFinished' && message.command === 'updateModelSetting'));
    });
});
