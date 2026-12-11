interface SidebarResources {
    nonce: string;
    cspSource: string;
    styleUri: string;
    scriptUri: string;
}

export function getSidebarHtml({ nonce, cspSource, styleUri, scriptUri }: SidebarResources): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>ShipIt</title>
    <link rel="stylesheet" href="${styleUri}">
</head>
<body>
    <header class="header">
        <div class="brand">
            <svg class="brand-mark" viewBox="0 0 28 28" fill="none" aria-hidden="true">
                <path d="m14 2 11 6v12l-11 6L3 20V8L14 2Z M3 8l11 6 11-6 M14 14v12 M8.5 5l11 6v5" />
            </svg>
            <div><h1>ShipIt</h1><p id="workspaceName" class="muted">Your PRD. In motion.</p></div>
        </div>
        <button id="modelShortcut" class="button-quiet" aria-controls="modelsPanel" aria-expanded="false">Models</button>
    </header>

    <main>
        <div id="commandError" class="notice error" role="alert" hidden></div>
        <section class="run-console" aria-labelledby="runTitle">
            <div class="section-heading">
                <span id="statusBadge" class="status" role="status">Loading</span>
                <span id="elapsedTime" class="time muted" aria-label="Session elapsed time" hidden></span>
            </div>
            <h2 id="runTitle">Loading your project...</h2>
            <p id="runDescription" class="muted">Reading your task list.</p>
            <div id="currentStory" class="current-story" hidden>
                <span class="muted">User story</span>
                <p id="currentStoryText"></p>
            </div>
            <div id="progressSection" class="progress-section" hidden>
                <div class="progress-caption"><span id="progressText"></span><span id="progressPercent" class="muted"></span></div>
                <progress id="taskProgress" max="100" value="0" aria-label="Completed PRD tasks"></progress>
                <p id="runMeta" class="muted"></p>
            </div>
            <p id="countdown" class="notice" hidden></p>
            <div class="run-actions">
                <button id="primaryAction" class="button-primary" disabled>Start loop</button>
                <button id="stopAction" class="button-stop" data-command="stop" hidden>Stop</button>
                <button id="stepAction" class="button-secondary" data-command="next" hidden>Run one task</button>
            </div>
            <p id="actionHint" class="hint">Copilot can edit files and run commands in this workspace.</p>
            <button id="manualAction" class="button-link" data-command="createManualPrd" hidden>Write a PRD instead</button>
        </section>

        <details id="modelsPanel" class="section">
            <summary><span>Models</span> <span id="modelSummary" class="summary-meta">Connecting...</span></summary>
            <div class="section-content model-content">
                <p class="muted">Choose a model for each stage. Changes save automatically.</p>
                <p id="modelStatus" role="status">Loading the Copilot model catalog...</p>
                <p id="modelError" class="notice error" role="alert" hidden></p>
                <div id="modelFields" class="model-fields" aria-busy="true">
                    <div class="field">
                        <label for="modelPrd">PRD generation</label>
                        <select id="modelPrd" data-model-key="prdGeneration" aria-describedby="modelPrdHint" disabled><option>Loading...</option></select>
                        <p id="modelPrdHint" class="hint"></p>
                    </div>
                    <div class="field">
                        <label for="modelStories">User stories</label>
                        <select id="modelStories" data-model-key="userStoriesGeneration" aria-describedby="modelStoriesHint" disabled><option>Loading...</option></select>
                        <p id="modelStoriesHint" class="hint"></p>
                    </div>
                    <div class="field">
                        <label for="modelTask">Implementation</label>
                        <select id="modelTask" data-model-key="taskImplementation" aria-describedby="modelTaskHint" disabled><option>Loading...</option></select>
                        <p id="modelTaskHint" class="hint"></p>
                    </div>
                </div>
                <div class="toolbar">
                    <button id="refreshModels" class="button-secondary" disabled>Refresh models</button>
                    <button class="button-link" data-command="viewLogs">View logs</button>
                </div>
                <p class="hint">Models come from the Copilot SDK, not VS Code Chat. Availability depends on your Copilot account and organization policy.</p>
            </div>
        </details>

        <section id="roadmapSection" class="section" aria-labelledby="roadmapTitle" hidden>
            <div class="section-heading">
                <h2 id="roadmapTitle">Task roadmap</h2>
                <button class="button-link" data-command="openPrd">Open PRD</button>
            </div>
            <div class="task-tools">
                <label class="sr-only" for="taskSearch">Find a task or story</label>
                <input id="taskSearch" type="search" placeholder="Find a task or story" autocomplete="off">
                <label class="sr-only" for="taskFilter">Filter tasks</label>
                <select id="taskFilter">
                    <option value="all">All tasks</option>
                    <option value="remaining">Remaining</option>
                    <option value="complete">Completed</option>
                    <option value="blocked">Blocked</option>
                </select>
            </div>
            <p id="taskCount" class="hint" role="status"></p>
            <div id="taskList" class="task-list"></div>
            <div id="noMatches" class="empty-results" hidden>
                <p>No matching tasks.</p>
                <button id="clearFilters" class="button-link">Clear filters</button>
            </div>
            <button id="generateAllStories" class="button-secondary" data-command="generateAllUserStories" hidden>Generate missing stories</button>
        </section>

        <details id="activityPanel" class="section">
            <summary><span>Activity</span> <span id="activitySummary" class="summary-meta">No activity yet</span></summary>
            <div class="section-content">
                <div class="toolbar activity-toolbar">
                    <label class="checkbox-label"><input id="followLogs" type="checkbox" checked> Follow latest</label>
                    <button class="button-link" data-command="viewLogs">Full logs</button>
                </div>
                <div id="logsContainer" class="logs" tabindex="0" role="region" aria-label="Recent activity">
                    <p class="muted">Run a task to see progress here.</p>
                </div>
            </div>
        </details>

        <details id="projectPanel" class="section" hidden>
            <summary><span>PRD tools</span></summary>
            <div class="section-content">
                <p class="muted">Generate from your saved project description, or edit your PRD directly.</p>
                <div class="toolbar">
                    <button class="button-secondary" data-command="generatePrd" data-requires-idle>Generate PRD</button>
                    <button class="button-link" data-command="createManualPrd" data-requires-idle>Write PRD</button>
                    <button class="button-link" data-command="refresh">Refresh tasks</button>
                </div>
            </div>
        </details>
    </main>
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
