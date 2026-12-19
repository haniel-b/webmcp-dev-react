import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  configureWebMCP,
  useWebMCPContext,
  useWebMCPTool,
  type JsonSchemaObject,
} from "@webmcp-dev/react";
import {
  discoverChromeTools,
  executeChromeTool,
  hasWebMCPTestingApi,
} from "./testingApi.js";

type RecordCategory = "invoice" | "contract" | "audit";

interface PlaygroundRecord {
  id: string;
  title: string;
  category: RecordCategory;
  updatedAt: string;
}

interface LogEntry {
  id: number;
  timestamp: string;
  hook: string;
  detail: string;
}

const INITIAL_RECORDS: readonly PlaygroundRecord[] = [
  {
    id: "rec-1",
    title: "Q4 Cloud Invoice",
    category: "invoice",
    updatedAt: "2026-12-01",
  },
  {
    id: "rec-2",
    title: "Enterprise Renewal",
    category: "contract",
    updatedAt: "2026-12-05",
  },
  {
    id: "rec-3",
    title: "Security Audit",
    category: "audit",
    updatedAt: "2026-12-10",
  },
  {
    id: "rec-4",
    title: "API Usage Report",
    category: "invoice",
    updatedAt: "2026-12-14",
  },
];

const searchRecordsSchema = z.object({
  query: z.string().min(1),
  limit: z.number().int().min(1).max(20).optional(),
});

const createRecordSchema: JsonSchemaObject = {
  type: "object",
  properties: {
    title: { type: "string", minLength: 2, maxLength: 80 },
    category: { type: "string", enum: ["invoice", "contract", "audit"] },
  },
  required: ["title", "category"],
  additionalProperties: false,
};

const deleteRecordSchema = z.object({
  id: z.string().min(1),
});

interface WorkspaceToolsProps {
  pendingReadiness: boolean;
  onSearch: (query: string, limit?: number) => {
    query: string;
    matches: PlaygroundRecord[];
    total: number;
  };
  onCreate: (title: string, category: RecordCategory) => {
    created: PlaygroundRecord;
  };
  onDelete: (id: string) =>
    | { deleted: string }
    | { deleted: false; reason: "not_found"; id: string };
}

function WorkspaceTools({
  pendingReadiness,
  onSearch,
  onCreate,
  onDelete,
}: WorkspaceToolsProps) {
  const searchTool = useWebMCPTool({
    name: "search_records",
    title: "Search Workspace Records",
    description: "Filter workspace records by title, category, or ID",
    inputSchema: searchRecordsSchema,
    pending: pendingReadiness,
    annotations: {
      readOnlyHint: true,
      debugging: true,
    },
    execute: async ({ query, limit }) => onSearch(query, limit),
  });

  const createTool = useWebMCPTool<{ title: string; category: RecordCategory }>({
    name: "create_record",
    title: "Create Workspace Record",
    description: "Add a new record using raw JSON Schema Draft 2020-12",
    inputSchema: createRecordSchema,
    annotations: {
      readOnlyHint: false,
    },
    execute: async ({ title, category }) => onCreate(title, category),
  });

  const deleteTool = useWebMCPTool({
    name: "delete_record",
    title: "Delete Workspace Record",
    description: "Delete a workspace record by ID with human confirmation",
    inputSchema: deleteRecordSchema,
    requireConfirm: {
      title: "Confirm Record Deletion",
      description:
        "This will permanently remove the selected record from the local playground list.",
      confirmLabel: "Confirm",
      cancelLabel: "Cancel",
    },
    execute: async ({ id }) => onDelete(id),
  });

  return (
    <div className="tool-pills" data-testid="mounted-tools-status">
      <div className="tool-row">
        <span>
          <code>search_records</code> (Zod v4, readOnlyHint
          {pendingReadiness ? ", pending: true" : ""})
        </span>
        <span
          className="badge"
          data-testid="tool-status-search_records"
        >
          {searchTool.isRegistered ? "registered" : "inactive"}
        </span>
      </div>
      <div className="tool-row">
        <span>
          <code>create_record</code> (Raw JSON Schema)
        </span>
        <span
          className="badge"
          data-testid="tool-status-create_record"
        >
          {createTool.isRegistered ? "registered" : "inactive"}
        </span>
      </div>
      <div className="tool-row">
        <span>
          <code>delete_record</code> (Zod v4 + native dialog confirm)
        </span>
        <span
          className="badge"
          data-testid="tool-status-delete_record"
        >
          {deleteTool.isRegistered ? "registered" : "inactive"}
        </span>
      </div>
    </div>
  );
}

interface PlaygroundShellProps {
  records: PlaygroundRecord[];
  highlightedIds: readonly string[];
  toolsMounted: boolean;
  viewerRole: boolean;
  pendingReadiness: boolean;
  logs: readonly LogEntry[];
  onToggleMount: () => void;
  onToggleViewerRole: () => void;
  onTogglePendingReadiness: () => void;
  onResetData: () => void;
  onClearLogs: () => void;
  onSearch: WorkspaceToolsProps["onSearch"];
  onCreate: WorkspaceToolsProps["onCreate"];
  onDelete: WorkspaceToolsProps["onDelete"];
}

function PlaygroundShell({
  records,
  highlightedIds,
  toolsMounted,
  viewerRole,
  pendingReadiness,
  logs,
  onToggleMount,
  onToggleViewerRole,
  onTogglePendingReadiness,
  onResetData,
  onClearLogs,
  onSearch,
  onCreate,
  onDelete,
}: PlaygroundShellProps) {
  const { isSupported, runtime, activeTools } = useWebMCPContext();
  const [testingReady, setTestingReady] = useState(false);
  const [runningLabel, setRunningLabel] = useState<string | null>(null);
  const [output, setOutput] = useState<string>(
    '{\n  "hint": "Click T1 Discover Tools or any test action above."\n}'
  );
  const [customTool, setCustomTool] = useState<string>("search_records");
  const [customInputJson, setCustomInputJson] = useState<string>(
    '{\n  "query": "audit"\n}'
  );

  useEffect(() => {
    setTestingReady(hasWebMCPTestingApi());
  }, []);

  const runAction = async (label: string, fn: () => Promise<unknown>) => {
    setRunningLabel(label);
    try {
      const result = await fn();
      setOutput(JSON.stringify(result, null, 2));
    } catch (err) {
      setOutput(
        JSON.stringify(
          {
            error: true,
            message: err instanceof Error ? err.message : String(err),
          },
          null,
          2
        )
      );
    } finally {
      setRunningLabel(null);
    }
  };

  const handleCustomExecute = () => {
    void runAction(`custom:${customTool}`, async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(customInputJson);
      } catch (err) {
        return {
          error: true,
          code: "INVALID_JSON_INPUT",
          message: err instanceof Error ? err.message : "Invalid JSON",
        };
      }
      return executeChromeTool(customTool, parsed);
    });
  };

  return (
    <main className="page">
      <header className="header">
        <div>
          <h1>@webmcp-dev/react Playground (Provider-Free v0.2)</h1>
          <p>
            Interactive React 19 + Strict Mode sandbox with zero{" "}
            <code>&lt;WebMCPProvider&gt;</code>: standalone{" "}
            <code>useWebMCPContext</code>, imperative{" "}
            <code>configureWebMCP</code> interceptors, independent{" "}
            <code>pending</code> readiness, Zod/JSON Schema validation, and
            zero-wrapper native <code>&lt;dialog&gt;</code> confirmations.
          </p>
        </div>
      </header>

      <section className="status-bar" aria-label="WebMCP Status">
        <span className={`pill ${isSupported ? "ok" : "warn"}`}>
          isSupported:{" "}
          <code data-testid="is-supported">{String(isSupported)}</code>
        </span>
        <span className={`pill ${isSupported ? "ok" : "warn"}`}>
          runtime: <code data-testid="runtime">{runtime}</code>
        </span>
        <span className="pill">
          activeTools:{" "}
          <code data-testid="active-tools">
            {activeTools.length > 0 ? activeTools.join(",") : "none"}
          </code>
        </span>
        <span className={`pill ${testingReady ? "ok" : "warn"}`}>
          testing API:{" "}
          <code data-testid="testing-api-status">
            {testingReady ? "ready" : "unavailable"}
          </code>
        </span>
      </section>

      {(!isSupported || !testingReady) && (
        <section className="banner" data-testid="launch-banner">
          <strong>
            Chrome WebMCP flags not detected in this browser tab.
          </strong>
          <span>
            Tools still degrade safely with zero errors (`isSupported: false`).
            To enable live tool execution and the simulator buttons below, open
            this URL in Chrome 159+ launched with WebMCP testing flags:
          </span>
          <pre>
            {`# Windows (PowerShell)\n& "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --enable-features=WebMCP --enable-webmcp-testing\n\n# macOS (Chrome Canary)\nopen -a "Google Chrome Canary" --args --enable-features=WebMCP --enable-webmcp-testing\n\n# Linux\n/usr/bin/google-chrome --enable-features=WebMCP --enable-webmcp-testing`}
          </pre>
        </section>
      )}

      <div className="grid">
        <section className="card">
          <div className="card-header">
            <h2>Workspace State &amp; React Lifecycle</h2>
            <button
              type="button"
              data-testid="btn-reset-data"
              onClick={onResetData}
            >
              Reset Sample Data
            </button>
          </div>

          <div className="controls">
            <button
              type="button"
              className="primary"
              data-testid="btn-toggle-mount"
              onClick={onToggleMount}
            >
              {toolsMounted ? "Unmount Tools (AbortSignal)" : "Mount Tools"}
            </button>

            <label className="checkbox-row">
              <input
                type="checkbox"
                data-testid="toggle-viewer-role"
                checked={viewerRole}
                onChange={onToggleViewerRole}
              />
              <span>
                Simulate Viewer Role (block write tools via{" "}
                <code>configureWebMCP</code> <code>onBeforeExecute</code>)
              </span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                data-testid="toggle-pending-readiness"
                checked={pendingReadiness}
                onChange={onTogglePendingReadiness}
              />
              <span>
                Hold <code>waitForToolsUntil</code> open (
                <code>pending: {String(pendingReadiness)}</code> on{" "}
                <code>search_records</code>)
              </span>
            </label>
          </div>

          {toolsMounted ? (
            <WorkspaceTools
              pendingReadiness={pendingReadiness}
              onSearch={onSearch}
              onCreate={onCreate}
              onDelete={onDelete}
            />
          ) : (
            <div className="tool-pills" data-testid="unmounted-state">
              <span className="muted">
                Tool component unmounted. Registered tools should be cleared via{" "}
                <code>AbortController.abort()</code>.
              </span>
            </div>
          )}

          <div>
            <h3>Records ({records.length})</h3>
            <ul className="record-list" data-testid="records-list">
              {records.map((record) => {
                const isHighlighted = highlightedIds.includes(record.id);
                return (
                  <li
                    key={record.id}
                    data-testid={`record-${record.id}`}
                    className={`record-item${isHighlighted ? " highlighted" : ""}`}
                  >
                    <div>
                      <div className="record-title">{record.title}</div>
                      <div className="record-meta">
                        {record.id} · updated {record.updatedAt}
                      </div>
                    </div>
                    <span className="badge">{record.category}</span>
                  </li>
                );
              })}
              {records.length === 0 && (
                <li className="record-item">
                  <span className="muted">
                    No records left. Click Reset Sample Data to restore.
                  </span>
                </li>
              )}
            </ul>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h2>WebMCP Agent Simulator</h2>
            {runningLabel && (
              <span className="badge">Running {runningLabel}...</span>
            )}
          </div>

          <div className="button-grid">
            <button
              type="button"
              data-testid="btn-t1-discover"
              disabled={!testingReady || runningLabel !== null}
              onClick={() => {
                void runAction("discover", discoverChromeTools);
              }}
            >
              T1: Discover Tools (getTools)
            </button>
            <button
              type="button"
              data-testid="btn-t2-valid-search"
              disabled={!testingReady || runningLabel !== null}
              onClick={() => {
                void runAction("search_records", () =>
                  executeChromeTool("search_records", {
                    query: "invoice",
                    limit: 5,
                  })
                );
              }}
            >
              T2: Valid search_records (&quot;invoice&quot;)
            </button>
            <button
              type="button"
              data-testid="btn-t3-invalid-search"
              disabled={!testingReady || runningLabel !== null}
              onClick={() => {
                void runAction("invalid_search", () =>
                  executeChromeTool("search_records", { query: 123 })
                );
              }}
            >
              T3: Invalid search_records (query: 123)
            </button>
            <button
              type="button"
              className="danger"
              data-testid="btn-t4-delete"
              disabled={!testingReady || runningLabel !== null}
              onClick={() => {
                void runAction("delete_record", () =>
                  executeChromeTool("delete_record", { id: "rec-1" })
                );
              }}
            >
              T4/T5: delete_record (&quot;rec-1&quot;)
            </button>
            <button
              type="button"
              data-testid="btn-create-record"
              disabled={!testingReady || runningLabel !== null}
              onClick={() => {
                void runAction("create_record", () =>
                  executeChromeTool("create_record", {
                    title: "Q1 Partner Agreement",
                    category: "contract",
                  })
                );
              }}
            >
              Bonus: create_record (raw schema)
            </button>
          </div>

          <div className="custom-runner">
            <div className="custom-runner-row">
              <select
                aria-label="Tool name"
                data-testid="custom-tool-select"
                value={customTool}
                onChange={(event) => setCustomTool(event.target.value)}
              >
                <option value="search_records">search_records</option>
                <option value="create_record">create_record</option>
                <option value="delete_record">delete_record</option>
              </select>
              <button
                type="button"
                className="primary"
                data-testid="btn-custom-execute"
                disabled={!testingReady || runningLabel !== null}
                onClick={handleCustomExecute}
              >
                Execute Custom JSON
              </button>
            </div>
            <textarea
              aria-label="Custom tool input JSON"
              data-testid="custom-input-json"
              value={customInputJson}
              onChange={(event) => setCustomInputJson(event.target.value)}
            />
          </div>

          <div>
            <h3>Last Tool Output</h3>
            <pre className="output-panel" data-testid="simulator-output">
              {output}
            </pre>
          </div>

          <div>
            <div className="card-header">
              <h3>Interceptor &amp; Lifecycle Event Log</h3>
              <button
                type="button"
                data-testid="btn-clear-log"
                onClick={onClearLogs}
              >
                Clear Log
              </button>
            </div>
            <ul className="event-log" data-testid="event-log">
              {logs.map((entry) => (
                <li key={entry.id} className="event-item">
                  [{entry.timestamp}] <strong>{entry.hook}</strong>:{" "}
                  {entry.detail}
                </li>
              ))}
              {logs.length === 0 && (
                <li className="event-item">
                  <span className="muted">No events recorded yet.</span>
                </li>
              )}
            </ul>
          </div>
        </section>
      </div>
    </main>
  );
}

export function App() {
  const [records, setRecords] = useState<PlaygroundRecord[]>(() => [
    ...INITIAL_RECORDS,
  ]);
  const [highlightedIds, setHighlightedIds] = useState<string[]>([]);
  const [toolsMounted, setToolsMounted] = useState<boolean>(true);
  const [viewerRole, setViewerRole] = useState<boolean>(false);
  const [pendingReadiness, setPendingReadiness] = useState<boolean>(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const recordsRef = useRef<PlaygroundRecord[]>(records);
  recordsRef.current = records;

  const viewerRoleRef = useRef<boolean>(viewerRole);
  viewerRoleRef.current = viewerRole;

  const nextRecordIdRef = useRef<number>(5);
  const nextLogIdRef = useRef<number>(1);

  const appendLog = useCallback((hook: string, detail: string) => {
    const entry: LogEntry = {
      id: nextLogIdRef.current++,
      timestamp: new Date().toISOString().slice(11, 19),
      hook,
      detail,
    };
    setLogs((prev) => [entry, ...prev].slice(0, 40));
  }, []);

  const handleSearch = useCallback(
    (query: string, limit = 10) => {
      const normalized = query.trim().toLowerCase();
      const matches = recordsRef.current
        .filter(
          (record) =>
            record.title.toLowerCase().includes(normalized) ||
            record.category.toLowerCase().includes(normalized) ||
            record.id.toLowerCase().includes(normalized)
        )
        .slice(0, limit);
      setHighlightedIds(matches.map((record) => record.id));
      return {
        query,
        matches,
        total: matches.length,
      };
    },
    []
  );

  const handleCreate = useCallback(
    (title: string, category: RecordCategory) => {
      const created: PlaygroundRecord = {
        id: `rec-${nextRecordIdRef.current++}`,
        title: title.trim(),
        category,
        updatedAt: new Date().toISOString().slice(0, 10),
      };
      const updated = [created, ...recordsRef.current];
      recordsRef.current = updated;
      setRecords(updated);
      setHighlightedIds([created.id]);
      return { created };
    },
    []
  );

  const handleDelete = useCallback((id: string) => {
    const exists = recordsRef.current.some((record) => record.id === id);
    if (!exists) {
      return { deleted: false as const, reason: "not_found" as const, id };
    }
    const updated = recordsRef.current.filter((record) => record.id !== id);
    recordsRef.current = updated;
    setRecords(updated);
    setHighlightedIds((prev) => prev.filter((item) => item !== id));
    return { deleted: id };
  }, []);

  const handleResetData = useCallback(() => {
    const reset = [...INITIAL_RECORDS];
    recordsRef.current = reset;
    nextRecordIdRef.current = 5;
    setRecords(reset);
    setHighlightedIds([]);
  }, []);

  useEffect(() => {
    return configureWebMCP({
      onBeforeExecute: ({ toolName, annotations }) => {
        const readOnly = Boolean(annotations?.readOnlyHint);
        const blocked = viewerRoleRef.current && !readOnly;
        appendLog(
          "onBeforeExecute",
          `${toolName} -> ${blocked ? "blocked (viewer role)" : "allowed"}`
        );
        if (blocked) {
          return { allow: false, reason: "viewer_role_read_only" };
        }
        return { allow: true };
      },
      onAfterExecute: ({ toolName, outcome, durationMs }) => {
        appendLog(
          "onAfterExecute",
          `${toolName} -> ${outcome} (${durationMs.toFixed(1)}ms)`
        );
      },
      onToolError: (event) => {
        appendLog(
          "onToolError",
          `[${event.category}] ${event.toolName}: ${event.message}`
        );
      },
      onRegistrationChange: ({ action, toolName, activeTools }) => {
        appendLog(
          "onRegistrationChange",
          `${action} ${toolName} (active=${activeTools.length})`
        );
      },
    });
  }, [appendLog]);

  return (
    <PlaygroundShell
      records={records}
      highlightedIds={highlightedIds}
      toolsMounted={toolsMounted}
      viewerRole={viewerRole}
      pendingReadiness={pendingReadiness}
      logs={logs}
      onToggleMount={() => setToolsMounted((prev) => !prev)}
      onToggleViewerRole={() => setViewerRole((prev) => !prev)}
      onTogglePendingReadiness={() => setPendingReadiness((prev) => !prev)}
      onResetData={handleResetData}
      onClearLogs={() => setLogs([])}
      onSearch={handleSearch}
      onCreate={handleCreate}
      onDelete={handleDelete}
    />
  );
}
