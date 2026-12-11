(() => {
    'use strict';
    const vscode = acquireVsCodeApi();
    const $ = id => document.getElementById(id);
    const saved = vscode.getState() || {};
    const openTasks = new Set(Array.isArray(saved.openTasks) ? saved.openTasks : []);
    const pendingCommands = new Set();
    const workCommands = new Set(['start', 'next', 'generatePrd', 'generateUserStories', 'generateAllUserStories']);
    const modelFields = ['modelPrd', 'modelStories', 'modelTask'];
    let state = {
        status: 'idle', iteration: 0, currentTask: '', activeTaskDescription: '',
        activeUserStory: '', countdown: 0, sessionStartTime: 0, isPrdGenerating: false,
        stats: { total: 0, completed: 0, pending: 0 }, tasks: [], userStories: [],
        logs: [], hasWorkspace: false, workspaceName: ''
    };
    let settings = { modelSettings: {}, availableModels: [], modelState: 'loading', modelError: '' };
    let loaded = false;
    let savingModel = false;
    let primaryCommand = 'start';
    let taskSignature = '';
    let logSignature = '';
    let elapsedTimer;

    function text(id, value) {
        const content = String(value);
        if ($(id).textContent !== content) { $(id).textContent = content; }
    }

    function persist() {
        vscode.setState({
            openTasks: [...openTasks],
            modelsOpen: $('modelsPanel').open,
            activityOpen: $('activityPanel').open,
            projectOpen: $('projectPanel').open,
            search: $('taskSearch').value,
            filter: $('taskFilter').value,
            followLogs: $('followLogs').checked
        });
    }

    function isActive() {
        return state.status !== 'idle' || state.isPrdGenerating;
    }

    function isBusy() {
        return isActive() || [...pendingCommands].some(command => workCommands.has(command));
    }

    function send(command, extra = {}) {
        if (pendingCommands.has(command)) { return; }
        if (workCommands.has(command) && isBusy()) { return; }
        $('commandError').hidden = true;
        pendingCommands.add(command);
        vscode.postMessage({ type: command, ...extra });
        updateUI();
    }

    function showModels() {
        $('modelsPanel').open = true;
        $('modelsPanel').querySelector('summary').focus();
        $('modelsPanel').scrollIntoView({ block: 'nearest' });
        persist();
    }

    function updateElapsedTime() {
        const seconds = Math.max(0, Math.floor((Date.now() - state.sessionStartTime) / 1000));
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor(seconds % 3600 / 60);
        text('elapsedTime', (hours ? hours + ':' : '') + String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0'));
    }

    function updateUI() {
        const active = isActive();
        const busy = isBusy();
        const paused = state.status === 'paused';
        const { total, completed, pending } = state.stats;
        const complete = total > 0 && completed === total;
        const hasTasks = total > 0;
        const blocked = state.tasks.filter(task => task.status === 'BLOCKED').length;
        const stopping = pendingCommands.has('stop');
        const starting = busy && !active;
        let status = 'Ready';
        let title = 'Ready when you are.';
        let description = state.nextTask?.description || 'Start the loop to work through your remaining tasks.';
        if (!loaded) {
            status = 'Loading';
            title = 'Loading your project...';
            description = 'Reading your task list.';
        } else if (!state.hasWorkspace) {
            status = 'No workspace';
            title = 'Open a project to begin.';
            description = 'Open a trusted workspace folder in VS Code, then create a PRD for ShipIt to follow.';
        } else if (busy) {
            status = stopping ? 'Stopping' : paused ? 'Paused' : state.isPrdGenerating ? 'Generating PRD' : state.countdown > 0 ? 'Review window' : starting ? 'Starting' : 'In progress';
            title = state.isPrdGenerating ? 'Turning your idea into a plan.' : state.activeTaskDescription || state.currentTask || (starting ? 'Starting your request...' : 'Working on your project.');
            description = stopping ? 'Cancelling the active request. Existing file edits are kept.'
                : paused ? 'The active request may finish. No next step will start until you resume.'
                : state.isPrdGenerating ? 'Copilot is creating your task list. You can follow progress in Activity.'
                : state.countdown > 0 ? 'Review the latest changes before the next step.'
                : 'Copilot is working in your workspace. Follow its progress in Activity.';
        } else if (!hasTasks) {
            title = 'What are we shipping?';
            description = 'Describe your project. ShipIt turns your PRD into tasks, stories, and working code.';
        } else if (complete) {
            status = 'Complete';
            title = 'Every task, checked off.';
            description = 'Your PRD is complete. Review the changes and run your checks before you ship.';
        } else if (pending === 0) {
            status = 'Needs attention';
            title = 'No runnable tasks.';
            description = 'Unblock tasks in your PRD to continue. Blocked work is not marked complete.';
        } else {
            title = 'Next up';
        }
        text('statusBadge', status);
        $('statusBadge').dataset.status = paused ? 'paused' : active ? state.status : complete ? 'complete' : 'idle';
        text('runTitle', title);
        text('runDescription', description);
        text('workspaceName', state.workspaceName || 'Your PRD. In motion.');
        $('currentStory').hidden = !active || !state.activeUserStory;
        text('currentStoryText', state.activeUserStory);
        $('progressSection').hidden = !hasTasks;
        const percent = total ? Math.round(completed / total * 100) : 0;
        text('progressText', completed + ' of ' + total + ' tasks complete');
        text('progressPercent', percent + '%');
        $('taskProgress').value = percent;
        $('taskProgress').setAttribute('aria-valuetext', completed + ' of ' + total + ' tasks complete');
        text('runMeta', pending + ' remaining' + (blocked ? ' / ' + blocked + ' blocked' : '') + (state.iteration ? ' / Run ' + state.iteration : ''));
        $('countdown').hidden = !active || paused || state.countdown <= 0;
        text('countdown', 'Next step in ' + state.countdown + 's. Pause to take more time.');
        const timed = active && state.sessionStartTime > 0;
        $('elapsedTime').hidden = !timed;
        if (timed && !elapsedTimer) {
            updateElapsedTime();
            elapsedTimer = setInterval(updateElapsedTime, 1000);
        } else if (!timed && elapsedTimer) {
            clearInterval(elapsedTimer);
            elapsedTimer = undefined;
        }

        primaryCommand = active ? paused ? 'resume' : 'pause' : !hasTasks ? 'generatePrd' : complete || pending === 0 ? 'openPrd' : 'start';
        const primaryLabel = {
            start: 'Start loop', resume: 'Resume loop', pause: 'Pause loop',
            generatePrd: 'Generate PRD', openPrd: 'Review PRD'
        }[primaryCommand];
        text('primaryAction', stopping ? 'Stopping...' : starting ? 'Starting...' : primaryLabel);
        $('primaryAction').disabled = !loaded || !state.hasWorkspace || stopping || starting || pendingCommands.has(primaryCommand);
        $('stopAction').hidden = !active;
        $('stopAction').disabled = stopping;
        $('stepAction').hidden = active || !hasTasks || pending === 0;
        $('stepAction').disabled = busy || !loaded;
        $('manualAction').hidden = hasTasks || busy || !loaded || !state.hasWorkspace;
        text('actionHint', active ? 'Pause waits at the next step. Stop cancels the request, not its file edits.'
            : !hasTasks ? 'Write and save the project description that opens, then select Generate PRD again.'
            : 'Copilot can edit files and run commands. Run one task to try it first.');
        $('roadmapSection').hidden = !hasTasks;
        $('projectPanel').hidden = !hasTasks;
        document.querySelectorAll('[data-requires-idle]').forEach(button => { button.disabled = busy; });
        const missingStories = state.tasks.some(task => !task.hasUserStories && task.status !== 'COMPLETE' && task.status !== 'BLOCKED');
        $('generateAllStories').hidden = !missingStories;
        $('generateAllStories').disabled = busy;
        renderTasks();
        renderLogs();
    }

    function element(tag, className, content) {
        const node = document.createElement(tag);
        if (className) { node.className = className; }
        if (content !== undefined) { node.textContent = content; }
        return node;
    }

    function taskStatus(task) {
        if (task.status === 'COMPLETE') { return ['complete', 'Done']; }
        if (task.status === 'BLOCKED') { return ['blocked', 'Blocked']; }
        if (isActive() && task.description === state.activeTaskDescription) {
            return ['active', state.status === 'paused' ? 'Paused' : 'In progress'];
        }
        return task.status === 'IN_PROGRESS' ? ['active', 'In progress'] : ['pending', 'Pending'];
    }

    function renderTasks() {
        const search = $('taskSearch').value.trim().toLocaleLowerCase();
        const filter = $('taskFilter').value;
        const signature = JSON.stringify([state.tasks, state.userStories, state.activeTaskDescription, state.activeUserStory, state.status, isBusy(), search, filter]);
        if (signature === taskSignature) { return; }
        taskSignature = signature;
        const focused = $('taskList').contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
        const storiesByTask = new Map();
        for (const story of state.userStories) {
            if (!storiesByTask.has(story.taskId)) { storiesByTask.set(story.taskId, []); }
            storiesByTask.get(story.taskId).push(story);
        }
        const tasks = state.tasks.filter(task => {
            if (filter === 'remaining' && task.status === 'COMPLETE') { return false; }
            if (filter === 'complete' && task.status !== 'COMPLETE') { return false; }
            if (filter === 'blocked' && task.status !== 'BLOCKED') { return false; }
            return !search || task.description.toLocaleLowerCase().includes(search) ||
                (storiesByTask.get(task.description) || []).some(story => story.description.toLocaleLowerCase().includes(search));
        });
        const fragment = document.createDocumentFragment();
        tasks.forEach(task => {
            const stories = storiesByTask.get(task.description) || [];
            const [status, label] = taskStatus(task);
            const details = element('details', 'task');
            details.dataset.status = status;
            details.open = openTasks.has(task.description);
            const summary = element('summary');
            summary.dataset.focusKey = 'task:' + task.description;
            summary.append(element('span', 'task-title', task.description));
            const meta = element('span', 'task-meta');
            meta.append(element('span', 'task-status', label));
            if (stories.length) {
                meta.append(element('span', '', stories.filter(story => story.status === 'COMPLETE').length + '/' + stories.length + ' stories'));
            } else {
                meta.append(element('span', '', 'No stories yet'));
            }
            summary.append(meta);
            details.append(summary);
            const body = element('div', 'task-body');
            if (stories.length) {
                const list = element('ul', 'stories');
                stories.forEach(story => {
                    const done = story.status === 'COMPLETE';
                    const active = !done && ((isActive() && story.taskId === state.activeTaskDescription && story.description === state.activeUserStory) || story.status === 'IN_PROGRESS');
                    const row = element('li', 'story');
                    row.dataset.status = done ? 'complete' : active ? 'active' : 'pending';
                    const symbol = element('span', 'story-symbol', done ? '\u2713' : active ? '\u25b6' : '\u25cb');
                    symbol.setAttribute('aria-hidden', 'true');
                    const content = element('div');
                    content.append(element('p', '', story.description), element('span', 'story-label', done ? 'Done' : active ? 'In progress' : 'Pending'));
                    row.append(symbol, content);
                    list.append(row);
                });
                body.append(list);
            } else {
                body.append(element('p', 'muted', task.status === 'BLOCKED' ? 'Unblock this task in your PRD before running it.' : task.status === 'COMPLETE' ? 'This task is complete.' : 'Break this task into smaller steps, or implement it directly when the loop starts.'));
                if (task.status !== 'COMPLETE' && task.status !== 'BLOCKED') {
                    const button = element('button', 'button-secondary', 'Generate stories');
                    button.disabled = isBusy();
                    button.dataset.focusKey = 'stories:' + task.description;
                    button.addEventListener('click', () => send('generateUserStories', { taskDescription: task.description }));
                    body.append(button);
                }
            }
            details.append(body);
            details.addEventListener('toggle', () => {
                if (!details.isConnected) { return; }
                if (details.open) { openTasks.add(task.description); } else { openTasks.delete(task.description); }
                persist();
            });
            fragment.append(details);
        });
        $('taskList').replaceChildren(fragment);
        $('noMatches').hidden = tasks.length > 0;
        text('taskCount', tasks.length + ' of ' + state.tasks.length + ' tasks');
        if (focused) {
            const target = [...$('taskList').querySelectorAll('[data-focus-key]')].find(node => node.dataset.focusKey === focused);
            const fallbackKey = focused.startsWith('stories:') ? 'task:' + focused.slice(8) : focused;
            const fallback = [...$('taskList').querySelectorAll('summary')].find(node => node.dataset.focusKey === fallbackKey);
            (target && !target.disabled ? target : fallback || $('taskSearch')).focus({ preventScroll: true });
        }
    }

    function renderLogs() {
        const signature = JSON.stringify(state.logs);
        if (signature === logSignature) { return; }
        logSignature = signature;
        const container = $('logsContainer');
        const scrollTop = container.scrollTop;
        const fragment = document.createDocumentFragment();
        if (!state.logs.length) {
            fragment.append(element('p', 'muted', 'Run a task to see progress here.'));
        }
        state.logs.forEach(entry => {
            const highlight = entry.startsWith('\u2b50');
            fragment.append(element('p', 'log-entry' + (highlight ? ' highlight' : ''), highlight ? entry.slice(1).trimStart() : entry));
        });
        container.replaceChildren(fragment);
        container.scrollTop = $('followLogs').checked ? container.scrollHeight : scrollTop;
        text('activitySummary', state.logs.length ? state.logs.length + ' recent events' : 'No activity yet');
    }

    function updateSettingsUI() {
        const { availableModels: models, modelSettings: selections, modelState } = settings;
        const ready = modelState === 'ready';
        const loading = modelState === 'loading';
        const enabled = models.filter(model => model.enabled !== false);
        const unavailable = Object.values(selections).some(value => !enabled.some(model => model.id === value));
        const summary = loading ? 'Loading...' : modelState === 'error' ? 'Connection failed'
            : modelState === 'empty' ? 'No models returned' : unavailable ? 'Check selections' : enabled.length + ' available';
        text('modelSummary', summary);
        $('modelShortcut').textContent = ready && !unavailable ? 'Models' : loading ? 'Models' : 'Models !';
        const message = loading ? 'Loading the Copilot model catalog...'
            : modelState === 'error' ? 'Could not load models. Authenticate Copilot CLI, then retry.'
            : modelState === 'empty' ? 'Copilot returned no models. Check your account access, then refresh.'
            : models.length + ' models returned / ' + enabled.length + ' available' + (models.length > enabled.length ? '. Restricted models are shown but cannot be selected.' : '.');
        if (!savingModel) { text('modelStatus', message); }
        $('modelFields').setAttribute('aria-busy', String(loading || savingModel));
        $('modelError').hidden = modelState !== 'error';
        text('modelError', settings.modelError || '');
        $('refreshModels').disabled = loading || savingModel;
        text('refreshModels', modelState === 'error' ? 'Retry connection' : 'Refresh models');
        modelFields.forEach(id => {
            const select = $(id);
            const selected = selections[select.dataset.modelKey] || '';
            const selectedModel = models.find(model => model.id === selected);
            const options = document.createDocumentFragment();
            if (!selectedModel) {
                const option = new Option(selected ? selected + (ready || modelState === 'empty' ? ' (unavailable)' : ' (not verified)') : 'Choose a model', selected);
                option.disabled = true;
                options.append(option);
            }
            models.forEach(model => {
                const option = new Option(model.name + (model.enabled === false ? ' (restricted)' : ''), model.id);
                option.disabled = model.enabled === false;
                options.append(option);
            });
            select.replaceChildren(options);
            select.value = selected;
            select.disabled = !ready || savingModel || enabled.length === 0;
            const invalid = (ready || modelState === 'empty') && (!selectedModel || selectedModel.enabled === false);
            select.setAttribute('aria-invalid', String(invalid));
            text(id + 'Hint', invalid ? selectedModel?.disabledReason || 'This saved model is unavailable. Choose another model.'
                : selected ? selected : 'Select the model to use for this stage.');
        });
    }

    window.addEventListener('message', event => {
        const message = event.data;
        if (message.type === 'fullState' || message.type === 'update') {
            const { type: _type, ...values } = message;
            state = { ...state, ...values };
            if (message.type === 'fullState') { loaded = true; }
            updateUI();
        } else if (message.type === 'settings') {
            settings = { ...settings, ...message };
            updateSettingsUI();
        } else if (message.type === 'modelSettingsChanged' || message.type === 'modelSettingSaved') {
            settings.modelSettings = message.modelSettings;
            if (message.type === 'modelSettingSaved') { savingModel = false; }
            updateSettingsUI();
            if (message.type === 'modelSettingSaved') { text('modelStatus', 'Model selection saved.'); }
        } else if (message.type === 'commandError') {
            text('commandError', message.message);
            $('commandError').hidden = false;
            if (message.command === 'updateModelSetting') {
                savingModel = false;
                settings.modelSettings = message.modelSettings;
                updateSettingsUI();
                text('modelStatus', 'Model selection was not saved. Try again.');
            }
        } else if (message.type === 'commandFinished') {
            pendingCommands.delete(message.command);
            updateUI();
        }
    });

    document.querySelectorAll('[data-command]').forEach(button => {
        button.addEventListener('click', () => send(button.dataset.command));
    });
    $('primaryAction').addEventListener('click', () => send(primaryCommand));
    $('modelShortcut').addEventListener('click', showModels);
    $('refreshModels').addEventListener('click', () => {
        settings.modelState = 'loading';
        updateSettingsUI();
        send('refreshModels');
    });
    modelFields.forEach(id => {
        $(id).addEventListener('change', event => {
            savingModel = true;
            const { value, dataset } = event.target;
            text('modelStatus', 'Saving model selection...');
            send('updateModelSetting', { key: dataset.modelKey, value });
            // Keep the pending choice visible until the host confirms or rejects it.
            modelFields.forEach(field => { $(field).disabled = true; });
            $('refreshModels').disabled = true;
            $('modelFields').setAttribute('aria-busy', 'true');
        });
    });
    $('taskSearch').value = typeof saved.search === 'string' ? saved.search : '';
    $('taskFilter').value = ['all', 'remaining', 'complete', 'blocked'].includes(saved.filter) ? saved.filter : 'all';
    ['taskSearch', 'taskFilter'].forEach(id => {
        $(id).addEventListener('input', () => { renderTasks(); persist(); });
    });
    $('clearFilters').addEventListener('click', () => {
        $('taskSearch').value = '';
        $('taskFilter').value = 'all';
        renderTasks();
        $('taskSearch').focus();
        persist();
    });
    $('followLogs').checked = saved.followLogs !== false;
    $('followLogs').addEventListener('change', () => {
        if ($('followLogs').checked) { $('logsContainer').scrollTop = $('logsContainer').scrollHeight; }
        persist();
    });
    for (const [id, key] of [['modelsPanel', 'modelsOpen'], ['activityPanel', 'activityOpen'], ['projectPanel', 'projectOpen']]) {
        $(id).open = saved[key] === true;
        $(id).addEventListener('toggle', () => {
            $('modelShortcut').setAttribute('aria-expanded', String($('modelsPanel').open));
            if (id === 'activityPanel' && $('activityPanel').open && $('followLogs').checked) {
                $('logsContainer').scrollTop = $('logsContainer').scrollHeight;
            }
            persist();
        });
    }
    updateUI();
    vscode.postMessage({ type: 'ready' });
})();
