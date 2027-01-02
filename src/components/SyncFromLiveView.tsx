import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ElementType, ReactNode } from 'react';
import moment from 'moment';
import {
    AlertTriangle, ArrowDownToLine, CheckCircle2, Copy, KeyRound, Link2, RefreshCw, Server, ShieldAlert, XCircle,
} from 'lucide-react';
import { Modal } from '@/components/base/modal/modal';
import { Button } from '@/components/base/button/button';
import { Badge } from '@/components/base/badges/badges';
import { Input } from '@/components/base/input/input';
import { Select } from '@/components/base/select/select';
import { cx } from '@/utils/cx';
import { apiFetch } from '@/utils/api';
import type {
    SyncAction, SyncConfigView, SyncEntry, SyncJob, SyncPlan, SyncRemoteProfile, SyncReport,
} from '@/types/sync';

interface SyncFromLiveViewProps {
    onClose: () => void;
    selectedProfileId: string;
    profileName?: string;
    /** Called once an apply has changed files on disk, so the app can re-read them. */
    onApplied?: () => void;
    isPanel?: boolean;
}

// A preview with persistence on can list thousands of files. The counts above
// the list are the whole truth; the list itself is for reading, so it is capped.
const MAX_ROWS = 400;

const ACTION_STYLE: Record<SyncAction, { label: string; color: 'success' | 'warning' | 'error' }> = {
    add: { label: 'Add', color: 'success' },
    change: { label: 'Replace', color: 'warning' },
    delete: { label: 'Delete', color: 'error' },
};

const PHASE_LABEL: Record<string, string> = {
    starting: 'Starting',
    downloading: 'Downloading from the source',
    installing: 'Putting files in place',
    done: 'Finishing',
};

function formatBytes(n: number | undefined): string {
    if (!n) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const jsonHeaders = () => ({
    'Content-Type': 'application/json',
    'X-Editor-ID': localStorage.getItem('dayz-editor:id') || 'unknown',
});

/** Read a response's error message, whatever shape the failure took. */
async function errorOf(res: Response): Promise<string> {
    try {
        const body = await res.json();
        return body?.error || `Request failed (${res.status})`;
    } catch {
        return `Request failed (${res.status})`;
    }
}

function Card({ icon: Icon, title, children }: { icon: ElementType; title: string; children: ReactNode }) {
    return (
        <section className="bg-gray-50 p-4 rounded-xl border border-gray-200 dark:bg-gray-900 dark:border-gray-800 space-y-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
                <Icon size={18} className="text-primary-600" />
                {title}
            </h3>
            {children}
        </section>
    );
}

function Notice({ tone, children }: { tone: 'warning' | 'error' | 'success'; children: ReactNode }) {
    const tones = {
        warning: 'bg-warning-50 border-warning-200 text-warning-800 dark:bg-warning-900/10 dark:border-warning-800 dark:text-warning-300',
        error: 'bg-error-50 border-error-200 text-error-800 dark:bg-error-900/10 dark:border-error-800 dark:text-error-300',
        success: 'bg-success-50 border-success-200 text-success-800 dark:bg-success-900/10 dark:border-success-800 dark:text-success-300',
    };
    const Icon = tone === 'warning' ? AlertTriangle : tone === 'error' ? XCircle : CheckCircle2;
    return (
        <div className={cx('p-3 rounded-lg border flex gap-3 text-sm', tones[tone])}>
            <Icon size={18} className="shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">{children}</div>
        </div>
    );
}

function PathList({ paths }: { paths?: string[] }) {
    if (!paths?.length) return null;
    return (
        <ul className="mt-1.5 space-y-0.5 font-mono text-xs break-all">
            {paths.map((p) => <li key={p}>{p}</li>)}
        </ul>
    );
}

export default function SyncFromLiveView({ onClose, selectedProfileId, profileName, onApplied, isPanel = false }: SyncFromLiveViewProps) {
    const [config, setConfig] = useState<SyncConfigView | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);

    // Connection
    const [baseUrl, setBaseUrl] = useState('');
    const [token, setToken] = useState('');
    const [savingSource, setSavingSource] = useState(false);
    const [sourceStatus, setSourceStatus] = useState<{ ok: boolean; message: string } | null>(null);
    const [remoteProfiles, setRemoteProfiles] = useState<SyncRemoteProfile[]>([]);

    // Link
    const [remoteProfileId, setRemoteProfileId] = useState('');
    const [excludesText, setExcludesText] = useState('');
    const [savingLink, setSavingLink] = useState(false);
    const [linkSaved, setLinkSaved] = useState(false);

    // Sync
    const [includePersistence, setIncludePersistence] = useState(false);
    const [plan, setPlan] = useState<SyncPlan | null>(null);
    const [previewing, setPreviewing] = useState(false);
    const [syncError, setSyncError] = useState<{ message: string; paths?: string[] } | null>(null);
    const [filter, setFilter] = useState<SyncAction | 'all'>('all');
    const [confirmStopped, setConfirmStopped] = useState(false);
    const [job, setJob] = useState<SyncJob | null>(null);
    const [result, setResult] = useState<SyncReport | null>(null);

    // Source role
    const [newToken, setNewToken] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

    const onAppliedRef = useRef(onApplied);
    onAppliedRef.current = onApplied;

    const loadRemoteProfiles = useCallback(async () => {
        const res = await apiFetch('/api/sync/remote-profiles');
        const body = await res.json();
        setRemoteProfiles(body.profiles || []);
        setSourceStatus(body.ok
            ? { ok: true, message: `Connected. ${body.profiles.length} profile${body.profiles.length === 1 ? '' : 's'} on the source server.` }
            : { ok: false, message: body.error || 'Could not reach the source server.' });
    }, []);

    const loadConfig = useCallback(async () => {
        try {
            const res = await apiFetch('/api/sync/config', { profileId: selectedProfileId });
            if (!res.ok) throw new Error(await errorOf(res));
            const view: SyncConfigView = await res.json();
            setConfig(view);
            setLoadError(null);
            return view;
        } catch (e: any) {
            setLoadError(e?.message || String(e));
            return null;
        }
    }, [selectedProfileId]);

    // Initial load, and again whenever the operator switches profile.
    useEffect(() => {
        let alive = true;
        setPlan(null);
        setResult(null);
        setSyncError(null);
        (async () => {
            const view = await loadConfig();
            if (!alive || !view) return;
            setBaseUrl(view.source?.baseUrl || '');
            setRemoteProfileId(view.link?.remoteProfileId || '');
            setExcludesText((view.link?.excludes || []).join('\n'));
            if (view.source) await loadRemoteProfiles().catch(() => { /* shown as not connected */ });
            // Pick up an apply that is still running, e.g. after a page reload.
            const st = await apiFetch('/api/sync/status', { profileId: selectedProfileId });
            if (alive && st.ok) {
                const body = await st.json();
                if (body.job?.state === 'running') setJob(body.job);
            }
        })();
        return () => { alive = false; };
    }, [selectedProfileId, loadConfig, loadRemoteProfiles]);

    // Follow a running apply to its end.
    const running = job?.state === 'running';
    useEffect(() => {
        if (!running) return;
        const timer = setInterval(async () => {
            try {
                const res = await apiFetch('/api/sync/status', { profileId: selectedProfileId });
                if (!res.ok) return;
                const body = await res.json();
                const next: SyncJob | null = body.job;
                if (!next) return;
                setJob(next);
                if (next.state === 'done' && next.report) {
                    setResult(next.report);
                    setPlan(null);
                    loadConfig();
                    onAppliedRef.current?.();
                } else if (next.state === 'failed' && next.error) {
                    setSyncError({ message: next.error.message, paths: next.error.paths });
                    setPlan(null);
                }
            } catch { /* transient; the next tick retries */ }
        }, 1000);
        return () => clearInterval(timer);
    }, [running, selectedProfileId, loadConfig]);

    const saveSource = async () => {
        setSavingSource(true);
        setSourceStatus(null);
        try {
            const res = await apiFetch('/api/sync/source', {
                method: 'PUT', headers: jsonHeaders(),
                body: JSON.stringify({ baseUrl, token: token || undefined }),
            });
            if (!res.ok) { setSourceStatus({ ok: false, message: await errorOf(res) }); return; }
            const body = await res.json();
            setToken('');
            setRemoteProfiles(body.profiles || []);
            setSourceStatus(body.ok
                ? { ok: true, message: `Connected. ${body.profiles.length} profile${body.profiles.length === 1 ? '' : 's'} on the source server.` }
                : { ok: false, message: `Saved, but: ${body.error}` });
            await loadConfig();
        } catch (e: any) {
            setSourceStatus({ ok: false, message: e?.message || String(e) });
        } finally {
            setSavingSource(false);
        }
    };

    const saveLink = async () => {
        setSavingLink(true);
        setLinkSaved(false);
        try {
            const remote = remoteProfiles.find((p) => p.id === remoteProfileId);
            const res = await apiFetch('/api/sync/link', {
                method: 'PUT', headers: jsonHeaders(), profileId: selectedProfileId,
                body: JSON.stringify({
                    remoteProfileId: remoteProfileId || null,
                    remoteProfileName: remote?.name || config?.link?.remoteProfileName || null,
                    excludes: excludesText.split('\n'),
                }),
            });
            if (!res.ok) { setSyncError({ message: await errorOf(res) }); return; }
            setLinkSaved(true);
            setPlan(null); // the exclusions changed what a sync would do
            await loadConfig();
        } finally {
            setSavingLink(false);
        }
    };

    const runPreview = async () => {
        setPreviewing(true);
        setSyncError(null);
        setResult(null);
        setPlan(null);
        setConfirmStopped(false);
        setFilter('all');
        try {
            const res = await apiFetch('/api/sync/preview', {
                method: 'POST', headers: jsonHeaders(), profileId: selectedProfileId,
                body: JSON.stringify({ includePersistence }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                setSyncError({ message: body?.error || `Preview failed (${res.status})`, paths: body?.paths });
                return;
            }
            setPlan(await res.json());
        } catch (e: any) {
            setSyncError({ message: e?.message || String(e) });
        } finally {
            setPreviewing(false);
        }
    };

    const runApply = async () => {
        if (!plan) return;
        const s = plan.summary;
        const sure = window.confirm(
            `Sync "${profileName || 'this profile'}" from ${plan.source.profile.name || 'the source server'}?\n\n`
            + `${s.add} file(s) added, ${s.change} replaced, ${s.delete} deleted.\n`
            + 'Replaced and deleted files are moved to a backup folder first.\n\n'
            + 'Unsaved edits in Lootmaster are discarded, and the editors reload from disk.',
        );
        if (!sure) return;
        setSyncError(null);
        try {
            const res = await apiFetch('/api/sync/apply', {
                method: 'POST', headers: jsonHeaders(), profileId: selectedProfileId,
                body: JSON.stringify({ planId: plan.id, confirmStopped }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                setSyncError({ message: body?.error || `Sync failed (${res.status})`, paths: body?.paths });
                if (body?.reason === 'plan_expired') setPlan(null);
                return;
            }
            setJob((await res.json()).job);
        } catch (e: any) {
            setSyncError({ message: e?.message || String(e) });
        }
    };

    const generateToken = async () => {
        if (config?.export.enabled
            && !window.confirm('Generate a new export token? The current one stops working, so any server pulling from this one needs the new token.')) return;
        const res = await apiFetch('/api/sync/export-token', { method: 'POST', headers: jsonHeaders() });
        if (res.ok) {
            setNewToken((await res.json()).token);
            setCopied(false);
            await loadConfig();
        }
    };

    const disableExport = async () => {
        if (!window.confirm('Turn the export off? Other servers can no longer pull from this one.')) return;
        const res = await apiFetch('/api/sync/export-token', { method: 'DELETE', headers: jsonHeaders() });
        if (res.ok) { setNewToken(null); await loadConfig(); }
    };

    const visible = useMemo<SyncEntry[]>(
        () => (plan ? plan.entries.filter((e) => filter === 'all' || e.action === filter) : []),
        [plan, filter],
    );

    const needsConfirm = !!plan?.warnings.some((w) => w.needsConfirm);
    const nothingToDo = !!plan && plan.entries.length === 0;
    const canApply = !!plan && !nothingToDo && !plan.blocked && !running && (!needsConfirm || confirmStopped);
    const linked = !!config?.link;
    const lastSync = config?.lastSync || null;
    const progress = job?.progress;
    const pct = progress && progress.phase === 'downloading' && progress.bytesTotal
        ? Math.round((progress.bytesDone / progress.bytesTotal) * 100)
        : progress && progress.filesTotal ? Math.round((progress.filesDone / progress.filesTotal) * 100) : 0;

    return (
        <Modal
            isOpen={true}
            onClose={onClose}
            title="Sync from live"
            description="Pull another server's mission files and mod settings down onto this one, so it matches. Nothing changes until you have seen the preview."
            inline={isPanel}
            footer={isPanel ? undefined : <Button variant="secondary-gray" onClick={onClose}>Close</Button>}
        >
            <div className="space-y-6 max-w-5xl">
                {loadError && <Notice tone="error">{loadError}</Notice>}

                {/* 1. Where to pull from */}
                <Card icon={Server} title="Source server">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <Input
                            label="Address"
                            placeholder="http://100.64.0.10:4317"
                            hint="The other server's Lootmaster, as this machine reaches it (its tunnel address)."
                            value={baseUrl}
                            onChange={(e) => setBaseUrl(e.target.value)}
                        />
                        <Input
                            label="Export token"
                            type="password"
                            autoComplete="off"
                            placeholder={config?.source?.tokenSet ? 'Saved. Enter a new one to replace it.' : 'Generated on the source server'}
                            value={token}
                            onChange={(e) => setToken(e.target.value)}
                        />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                        <div className={cx('text-sm', sourceStatus?.ok ? 'text-success-700 dark:text-success-400' : 'text-error-700 dark:text-error-400')}>
                            {sourceStatus?.message}
                        </div>
                        <Button
                            variant="secondary-gray"
                            icon={Link2}
                            onClick={saveSource}
                            disabled={savingSource || !baseUrl.trim() || (!token.trim() && !config?.source?.tokenSet)}
                        >
                            {savingSource ? 'Connecting...' : 'Save and test'}
                        </Button>
                    </div>

                    {config?.source && (
                        <div className="pt-4 border-t border-gray-200 dark:border-gray-800 space-y-4">
                            <Select
                                label={`Source profile that "${profileName || 'this profile'}" mirrors`}
                                value={remoteProfileId}
                                onChange={(e) => { setRemoteProfileId(e.target.value); setLinkSaved(false); }}
                                options={[
                                    { label: 'Not linked', value: '' },
                                    ...remoteProfiles.map((p) => ({ label: `${p.name} (${p.missionName})`, value: p.id })),
                                    // Keep showing the saved link while the source is unreachable.
                                    ...(config.link && !remoteProfiles.some((p) => p.id === config.link!.remoteProfileId)
                                        ? [{ label: `${config.link.remoteProfileName || config.link.remoteProfileId} (saved)`, value: config.link.remoteProfileId }]
                                        : []),
                                ]}
                            />
                            <div className="space-y-1.5">
                                <label htmlFor="sync-excludes" className="text-sm font-medium text-gray-700 dark:text-gray-300">
                                    Leave these alone on this server
                                </label>
                                <textarea
                                    id="sync-excludes"
                                    rows={4}
                                    spellCheck={false}
                                    placeholder="Nothing excluded"
                                    className="flex w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-mono placeholder:font-sans placeholder:text-gray-400 dark:placeholder:text-gray-600 focus:outline-none focus:ring-4 focus:ring-primary-100 focus:border-primary-300 dark:bg-gray-950 dark:border-gray-700 dark:text-gray-100 dark:focus:ring-primary-900/30 dark:focus:border-primary-500"
                                    value={excludesText}
                                    onChange={(e) => { setExcludesText(e.target.value); setLinkSaved(false); }}
                                />
                                <p className="text-sm text-gray-500 dark:text-gray-400">
                                    One per line, starting with <code>mission/</code> or <code>profiles/</code>, such as <code>mission/init.c</code>. End with <code>/</code> for a whole folder;
                                    a bare name such as <code>*.py</code> matches anywhere. These files are never written or deleted by a sync.
                                </p>
                            </div>
                            <div className="flex items-center justify-end gap-3">
                                {linkSaved && <span className="text-sm text-success-700 dark:text-success-400">Saved</span>}
                                <Button variant="secondary-gray" onClick={saveLink} disabled={savingLink}>
                                    {savingLink ? 'Saving...' : 'Save'}
                                </Button>
                            </div>
                        </div>
                    )}
                </Card>

                {/* 2. Preview and apply */}
                <Card icon={ArrowDownToLine} title="Sync">
                    {lastSync && !result && (
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                            Last synced {moment(lastSync.at).fromNow()} by {lastSync.editorId}:
                            {' '}{lastSync.added} added, {lastSync.changed} replaced, {lastSync.deleted} deleted
                            {lastSync.failed?.length ? `, ${lastSync.failed.length} failed` : ''}.
                        </p>
                    )}

                    <label className="flex items-start gap-3 text-sm cursor-pointer">
                        <input
                            type="checkbox"
                            className="mt-0.5 size-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-700 dark:bg-gray-950"
                            checked={includePersistence}
                            disabled={running}
                            onChange={(e) => { setIncludePersistence(e.target.checked); setPlan(null); }}
                        />
                        <span>
                            <span className="font-medium text-gray-900 dark:text-white">Include world persistence</span>
                            <span className="block text-gray-500 dark:text-gray-400">
                                The storage folder and player data (bank balances, groups, quest progress). Replaces this server's world with the
                                source's. Stop the game server here first.
                            </span>
                        </span>
                    </label>

                    <div className="flex items-center gap-3">
                        <Button icon={RefreshCw} onClick={runPreview} disabled={!linked || previewing || running}>
                            {previewing ? 'Comparing...' : plan ? 'Preview again' : 'Preview'}
                        </Button>
                        {!linked && (
                            <span className="text-sm text-gray-500 dark:text-gray-400">
                                Connect to a source server and choose the profile to mirror first.
                            </span>
                        )}
                    </div>

                    {syncError && (
                        <Notice tone="error">
                            {syncError.message}
                            <PathList paths={syncError.paths} />
                        </Notice>
                    )}

                    {running && progress && (
                        <div className="space-y-2" role="status">
                            <div className="flex items-center justify-between text-sm text-gray-700 dark:text-gray-300">
                                <span>{PHASE_LABEL[progress.phase] || progress.phase}</span>
                                <span className="tabular-nums">
                                    {progress.phase === 'downloading'
                                        ? `${formatBytes(progress.bytesDone)} of ${formatBytes(progress.bytesTotal)}`
                                        : `${progress.filesDone} of ${progress.filesTotal} files`}
                                </span>
                            </div>
                            <div className="h-2 rounded-full bg-gray-200 dark:bg-gray-800 overflow-hidden">
                                <div className="h-full bg-primary-600 transition-all" style={{ width: `${pct}%` }} />
                            </div>
                        </div>
                    )}

                    {result && (
                        <Notice tone={result.failed.length ? 'warning' : 'success'}>
                            <p className="font-semibold">
                                {result.failed.length ? 'Synced, with problems' : 'Synced'}: {result.added} added, {result.changed} replaced, {result.deleted} deleted.
                            </p>
                            {result.failed.length > 0 && (
                                <>
                                    <p className="mt-1">{result.failed.length} file(s) could not be changed and were left as they were:</p>
                                    <PathList paths={result.failed.slice(0, 20).map((f) => `${f.root}/${f.path} (${f.error})`)} />
                                </>
                            )}
                            {result.driftedCount > 0 && (
                                <p className="mt-1">{result.driftedCount} world file(s) changed on the source during the copy; the newer content was kept.</p>
                            )}
                            <p className="mt-1">
                                What was replaced or deleted is in <code className="break-all">{result.backupDir}</code>. Restart the game server to load the new files.
                            </p>
                        </Notice>
                    )}

                    {plan && (
                        <div className="space-y-4">
                            {plan.blocked && (
                                <Notice tone="error">
                                    <span className="flex items-center gap-2 font-semibold"><ShieldAlert size={16} /> This sync cannot be applied</span>
                                    <p className="mt-1">{plan.blocked.message}</p>
                                </Notice>
                            )}
                            {plan.warnings.map((w) => (
                                <Notice key={w.code} tone="warning">
                                    {w.message}
                                    <PathList paths={w.paths} />
                                    {w.needsConfirm && (
                                        <label className="mt-2 flex items-center gap-2 font-medium cursor-pointer">
                                            <input
                                                type="checkbox"
                                                className="size-4 rounded border-warning-400 text-warning-600 focus:ring-warning-500"
                                                checked={confirmStopped}
                                                onChange={(e) => setConfirmStopped(e.target.checked)}
                                            />
                                            The game server here is stopped
                                        </label>
                                    )}
                                </Notice>
                            ))}

                            {nothingToDo ? (
                                <Notice tone="success">
                                    This server already matches {plan.source.profile.name || 'the source'}: {plan.summary.unchanged} file(s) compared, none differ.
                                </Notice>
                            ) : (
                                <>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {([['all', `All ${plan.entries.length}`], ['add', `Add ${plan.summary.add}`],
                                            ['change', `Replace ${plan.summary.change}`], ['delete', `Delete ${plan.summary.delete}`]] as const).map(([id, label]) => (
                                            <button
                                                key={id}
                                                type="button"
                                                aria-pressed={filter === id}
                                                onClick={() => setFilter(id)}
                                                className={cx(
                                                    'px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors',
                                                    filter === id
                                                        ? 'bg-primary-50 border-primary-300 text-primary-700 dark:bg-primary-900/20 dark:border-primary-700 dark:text-primary-300'
                                                        : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50 dark:bg-gray-950 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800',
                                                )}
                                            >
                                                {label}
                                            </button>
                                        ))}
                                        <span className="ml-auto text-sm text-gray-500 dark:text-gray-400">
                                            {plan.summary.unchanged} unchanged · {formatBytes(plan.summary.downloadBytes)} to download
                                            {plan.summary.excluded ? ` · ${plan.summary.excluded} excluded` : ''}
                                        </span>
                                    </div>

                                    <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-gray-200 bg-white dark:bg-gray-950 dark:border-gray-800">
                                        <table className="w-full text-sm">
                                            <tbody>
                                                {visible.slice(0, MAX_ROWS).map((e) => (
                                                    <tr key={`${e.action}:${e.root}/${e.path}`} className="border-b border-gray-100 last:border-0 dark:border-gray-800">
                                                        <td className="w-24 px-3 py-1.5 align-top">
                                                            <Badge size="sm" color={ACTION_STYLE[e.action].color}>{ACTION_STYLE[e.action].label}</Badge>
                                                        </td>
                                                        <td className="px-3 py-1.5 font-mono text-xs break-all text-gray-800 dark:text-gray-200">
                                                            <span className="text-gray-400">{e.root}/</span>{e.path}
                                                            {e.category === 'persistence' && <span className="ml-2 font-sans text-gray-400">world</span>}
                                                        </td>
                                                        <td className="w-40 px-3 py-1.5 text-right align-top text-xs tabular-nums text-gray-500 whitespace-nowrap dark:text-gray-400">
                                                            {e.action === 'change' ? `${formatBytes(e.localSize)} → ${formatBytes(e.size)}`
                                                                : formatBytes(e.action === 'add' ? e.size : e.localSize)}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                        {visible.length > MAX_ROWS && (
                                            <p className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">
                                                And {visible.length - MAX_ROWS} more. The counts above cover all of them.
                                            </p>
                                        )}
                                    </div>

                                    <div className="flex items-center justify-between gap-4">
                                        <p className="text-sm text-gray-500 dark:text-gray-400">
                                            Replaced and deleted files are moved into a backup folder, not destroyed.
                                        </p>
                                        <Button icon={ArrowDownToLine} onClick={runApply} disabled={!canApply}>
                                            {running ? 'Syncing...' : 'Apply sync'}
                                        </Button>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </Card>

                {/* 3. The other direction: letting a server pull from this one */}
                <Card icon={KeyRound} title="Let another server pull from this one">
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                        {config?.export.enabled
                            ? 'This server shares its mission files and settings, read-only, with any server that holds its export token.'
                            : 'Off. Generate a token here, then enter it on the server that should pull from this one.'}
                        {' '}Server identity files (GameLabs, BattlEye), admin permissions and logs are never shared.
                    </p>
                    {newToken && (
                        <Notice tone="warning">
                            <p className="font-semibold">Copy this token now. It is not shown again.</p>
                            <div className="mt-2 flex items-center gap-2">
                                <code className="flex-1 break-all rounded bg-white px-2 py-1 text-xs text-gray-900 dark:bg-gray-950 dark:text-gray-100">{newToken}</code>
                                <Button
                                    size="sm"
                                    variant="secondary-gray"
                                    icon={Copy}
                                    onClick={() => { navigator.clipboard?.writeText(newToken).then(() => setCopied(true)).catch(() => { /* select it by hand */ }); }}
                                >
                                    {copied ? 'Copied' : 'Copy'}
                                </Button>
                            </div>
                        </Notice>
                    )}
                    <div className="flex items-center gap-3">
                        <Button variant="secondary-gray" icon={KeyRound} onClick={generateToken}>
                            {config?.export.enabled ? 'Generate a new token' : 'Generate token'}
                        </Button>
                        {config?.export.enabled && (
                            <Button variant="tertiary" onClick={disableExport}>Turn off</Button>
                        )}
                    </div>
                </Card>
            </div>
        </Modal>
    );
}
