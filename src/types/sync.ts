// Shapes of the /api/sync/* responses (server/sync-pull.js, server/sync-config.js).

export type SyncAction = 'add' | 'change' | 'delete';
export type SyncCategory = 'mission' | 'settings' | 'persistence';

export interface SyncEntry {
    action: SyncAction;
    root: 'mission' | 'profiles';
    path: string;
    category: SyncCategory;
    /** Size on the source (add / change). */
    size?: number;
    /** Size here (change / delete). */
    localSize?: number;
}

export interface SyncCounts {
    add: number;
    change: number;
    delete: number;
    unchanged: number;
}

export interface SyncSummary extends SyncCounts {
    downloadBytes: number;
    deleteBytes: number;
    /** Files left alone by the exclusion list (counted on both servers). */
    excluded: number;
    /** Files left alone because one server could not read them. */
    held: number;
    byCategory: Partial<Record<SyncCategory, SyncCounts>>;
}

export interface SyncWarning {
    code: string;
    message: string;
    paths?: string[];
    /** The operator has to tick a box before this plan may be applied. */
    needsConfirm?: boolean;
}

export interface SyncPlan {
    id: string;
    createdAt: number;
    source: { baseUrl: string | null; profile: { id: string; name?: string; missionName?: string } };
    includePersistence: boolean;
    serverRunning: boolean | null;
    blocked: { code: string; message: string } | null;
    warnings: SyncWarning[];
    summary: SyncSummary;
    entries: SyncEntry[];
}

export interface SyncReport {
    id: string;
    at: number;
    editorId: string;
    source: SyncPlan['source'];
    includePersistence: boolean;
    added: number;
    changed: number;
    deleted: number;
    backedUp: number;
    failed: { action: SyncAction; root: string; path: string; error: string }[];
    driftedCount: number;
    backupDir: string;
}

export interface SyncJob {
    id: string;
    state: 'running' | 'done' | 'failed';
    startedAt: number;
    finishedAt: number | null;
    progress: { phase: string; filesDone: number; filesTotal: number; bytesDone: number; bytesTotal: number };
    report: SyncReport | null;
    error: { reason: string; message: string; paths?: string[] } | null;
}

export interface SyncRemoteProfile {
    id: string;
    name: string;
    missionName: string;
}

export interface SyncLink {
    remoteProfileId: string;
    remoteProfileName: string | null;
    excludes: string[];
}

export interface SyncConfigView {
    export: { enabled: boolean };
    source: { baseUrl: string; tokenSet: boolean } | null;
    link: SyncLink | null;
    skipReasons: Record<string, string>;
    lastSync: SyncReport | null;
}
