import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import type { CopilotClient } from '@github/copilot-sdk' with { 'resolution-mode': 'import' };
import { CopilotSdkService } from '../copilotSdk';

type ModelList = Awaited<ReturnType<CopilotClient['rpc']['models']['list']>>;

function model(id: string, policy?: 'enabled' | 'disabled' | 'unconfigured'): ModelList['models'][number] {
    return {
        id,
        name: `Model ${id}`,
        capabilities: { supports: {}, limits: { max_context_window_tokens: 1000 } },
        ...(policy && { policy: { state: policy, terms: '' } }),
    };
}

function fixture(models: ModelList['models']) {
    const service = new CopilotSdkService();
    const session = {
        sessionId: 'model-test',
        disconnect: mock.fn(async () => {}),
        on: () => () => {},
        sendAndWait: mock.fn(async () => ({ data: { content: 'Done' } })),
    };
    const client = {
        rpc: { models: { list: mock.fn(async (): Promise<ModelList> => ({ models })) } },
        createSession: mock.fn(async () => session),
        stop: mock.fn(async () => []),
    };
    // Install only the client boundary: these tests must never spawn the CLI.
    const start = mock.method(service, 'start', async () => {
        Object.assign(service, { client, isStarted: true });
        return true;
    });
    return { service, client, session, start };
}

suite('ShipIt model catalog', () => {
    teardown(() => mock.restoreAll());

    test('retains the complete catalog and policy states', async () => {
        const { service } = fixture([
            model('allowed', 'enabled'),
            model('restricted', 'disabled'),
            model('pending', 'unconfigured'),
            { ...model('unspecified'), name: '' },
        ]);
        assert.deepEqual(await service.getAvailableModels(), [
            { id: 'allowed', name: 'Model allowed', enabled: true },
            { id: 'restricted', name: 'Model restricted', enabled: false, disabledReason: 'Copilot model policy is disabled.' },
            { id: 'pending', name: 'Model pending', enabled: false, disabledReason: 'Copilot model policy is unconfigured.' },
            { id: 'unspecified', name: 'unspecified', enabled: true },
        ]);
    });

    test('refreshes the catalog without disrupting an active session', async () => {
        const { service, client, session, start } = fixture([model('original')]);
        assert.deepEqual(await service.sendPrompt('test', { model: 'original' }), { success: true, response: 'Done' });
        const before = await service.getAvailableModels();
        before[0].id = 'mutated';
        before.push({ id: 'injected', name: 'Injected' });
        assert.deepEqual(await service.getAvailableModels(), [
            { id: 'original', name: 'Model original', enabled: true },
        ]);
        assert.equal(client.rpc.models.list.mock.callCount(), 1);

        client.rpc.models.list.mock.mockImplementation(async () => ({ models: [model('new')] }));
        assert.deepEqual(await service.getAvailableModels(true), [
            { id: 'new', name: 'Model new', enabled: true },
        ]);
        assert.deepEqual(await service.getAvailableModels(), [
            { id: 'new', name: 'Model new', enabled: true },
        ]);
        assert.equal(client.rpc.models.list.mock.callCount(), 2);
        assert.equal(start.mock.callCount(), 1);
        assert.equal(service.getCurrentSession(), session);
        assert.equal(session.disconnect.mock.callCount(), 0);
        assert.equal(client.stop.mock.callCount(), 0);
        assert.equal(client.createSession.mock.callCount(), 1);
    });

    test('coalesces concurrent discovery and rejects stale results after stop', async () => {
        const { service, client } = fixture([model('fresh')]);
        await service.start();
        let finish!: (result: ModelList) => void;
        client.rpc.models.list.mock.mockImplementationOnce(
            () => new Promise<ModelList>(resolve => { finish = resolve; }),
        );
        const first = service.getAvailableModels();
        const second = service.getAvailableModels();
        assert.equal(client.rpc.models.list.mock.callCount(), 1);
        const rejected = Promise.all([
            assert.rejects(first, /disconnected while loading models/),
            assert.rejects(second, /disconnected while loading models/),
        ]);
        await service.stop();
        finish({ models: [model('stale')] });
        await rejected;
        assert.deepEqual(await service.getAvailableModels(), [
            { id: 'fresh', name: 'Model fresh', enabled: true },
        ]);
        assert.equal(client.rpc.models.list.mock.callCount(), 2);
    });

    test('distinguishes an empty catalog from a failed request and allows retry', async () => {
        const { service, client } = fixture([]);
        assert.deepEqual(await service.getAvailableModels(), []);
        const error = new Error('Model discovery failed');
        client.rpc.models.list.mock.mockImplementationOnce(async () => { throw error; });
        await assert.rejects(service.getAvailableModels(true), candidate => candidate === error);
        client.rpc.models.list.mock.mockImplementationOnce(async () => ({ models: [model('recovered')] }));
        assert.deepEqual(await service.getAvailableModels(), [
            { id: 'recovered', name: 'Model recovered', enabled: true },
        ]);
        assert.equal(client.rpc.models.list.mock.callCount(), 3);
    });

    test('rejects startup and malformed catalog failures', async () => {
        const { service, client, start } = fixture([]);
        start.mock.mockImplementationOnce(async () => false);
        await assert.rejects(service.getAvailableModels(), /could not start/);
        assert.equal(client.rpc.models.list.mock.callCount(), 0);
        client.rpc.models.list.mock.mockImplementationOnce(async () => ({ models: null } as unknown as ModelList));
        await assert.rejects(service.getAvailableModels(), /invalid model catalog/);
        assert.deepEqual(await service.getAvailableModels(), []);
    });

    test('rejects disabled and unknown models before replacing the active session', async () => {
        const { service, client, session } = fixture([
            model('allowed'), model('restricted', 'disabled'), model('pending', 'unconfigured'),
        ]);
        assert.equal((await service.sendPrompt('test', { model: 'allowed' })).success, true);
        for (const id of ['restricted', 'pending', 'unknown']) {
            assert.deepEqual(await service.sendPrompt('test', { model: id }), {
                success: false,
                error: `Model "${id}" is unavailable. Choose an enabled model in ShipIt settings.`,
            });
        }
        assert.equal(client.createSession.mock.callCount(), 1);
        assert.equal(session.sendAndWait.mock.callCount(), 1);
        assert.equal(session.disconnect.mock.callCount(), 0);
        assert.equal(service.getCurrentSession(), session);
    });

    test('accepts legacy model objects without an enabled flag', async () => {
        const { service, client } = fixture([]);
        mock.method(service, 'getAvailableModels', async () => [{ id: 'legacy', name: 'Legacy' }]);
        assert.deepEqual(await service.sendPrompt('test', { model: 'legacy' }), { success: true, response: 'Done' });
        assert.equal(client.createSession.mock.callCount(), 1);
    });
});
