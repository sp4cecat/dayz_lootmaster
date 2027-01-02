import { useCallback, useMemo, useState } from 'react';
import { useLootData } from './hooks/useLootData.js';
import { useHashRoute } from './hooks/useHashRoute';
import { CatalogProvider } from './contexts/CatalogContext';
import Filters from './components/Filters';
import TypesTable from './components/TypesTable';
import EditForm from './components/EditForm';
import { SyncIndicator } from './components/SyncIndicator';
import ExportModal from './components/ExportModal';
import UnknownEntriesModal from './components/UnknownEntriesModal';
import SummaryModal from './components/SummaryModal';
import { ManageDefinitionsModal } from './components/ManageDefinitionsModal';
import { NewGroupModal } from './components/NewGroupModal';
import { NewTypeModal } from './components/NewTypeModal';
import { RandomPresetsModal } from './components/RandomPresetsModal';
import EditorLogin from './components/EditorLogin';
import AdmRecordsModal from './components/AdmRecordsModal';
import ExpansionLogModal from './components/ExpansionLogModal';
import StashReportModal from './components/StashReportModal';
import TraderEditorModal from './components/TraderEditorModal';
import LintFilesModal from './components/LintFilesModal';
import MarketCategoryEditorModal from './components/MarketCategoryEditorModal';
import { ExpansionAirdropEditor } from './components/ExpansionAirdropEditor';
import { ExpansionBasesEditor } from './components/ExpansionBasesEditor';
import { CarrierLootEditor } from './components/deerisle/CarrierLootEditor';
import ProfileManager from './components/ProfileManager';
import { SnapshotModal } from './components/SnapshotModal';
import SyncFromLiveView from './components/SyncFromLiveView';
import { LoadoutDesigner } from './components/LoadoutDesigner';
import { SpawnableTypesManager } from './components/SpawnableTypesManager';
import HeatMapModal from './components/HeatMapModal';
import ItemScanModal from './components/ItemScanModal';
import ItemFinderView from './components/itemfinder/ItemFinderView';
import PlayerHistoryView from './components/history/PlayerHistoryView';
import { useFlags } from './hooks/useHistoryData';
import LiveMapView from './components/live/LiveMapView';
import ServerStatsView from './components/live/ServerStatsView';
import LeaderboardView from './components/live/LeaderboardView';
import { Sidebar } from './components/layout/Sidebar';
import { Breadcrumbs } from './components/layout/Breadcrumbs';
import { BootProgress } from './components/layout/BootProgress';
import { Button } from '@/components/base/button/button';
import { SectionSaveButton } from '@/components/base/SectionSaveButton';
import { NAV_ITEMS } from './consts/navigation';
import { cx } from './utils/cx';
import { 
    Undo,
    Redo,
    Download,
    RefreshCw,
    AlertTriangle,
    FolderPlus,
    FilePlus,
    X
} from 'lucide-react';
import type { Type } from './utils/xml';


export default function App() {
    const {
        loading,
        error,
        definitions,
        lootTypes,
        setLootTypes,
        filters,
        setFilters,
        selection,
        setSelection,
        lastClickedId,
        setLastClickedId,
        pushHistory,
        undo,
        redo,
        canUndo,
        canRedo,
        unknowns,
        resolveUnknowns,
        summary,
        summaryOpen,
        closeSummary,
        groups,
        manage,
        getGroupTypes,
        getGroupFiles,
        addGroup,
        addType,
        cleDirty,
        spawnableDirty,
        randomPresetsDirty,
        storageDiff,
        setChangeEditorID,
        reloadFromFiles,
        persistCleChanges,
        persistSpawnableChanges,
        persistRandomPresetsChanges,
        spawnableFilesByGroup,
        spawnableTypesByGroup,
        setSpawnableTypesByGroup,
        randomPresets,
        setRandomPresets,
        loadouts,
        setLoadouts,
        globalsDefaults,
        loadWarnings,
        // Profiles
        profiles,
        selectedProfileId,
        setSelectedProfileId,
        selectedProfile
    } = useLootData();

    // Live loot-cycle flags at high or above, for the nav badge. Polled here rather
    // than inside Player History so the count is visible from every other view —
    // that being the point of a badge. Stops itself when history is disabled.
    const { items: highFlags } = useFlags(15000, { minSeverity: 'high' });
    const navBadges = useMemo(
        () => (highFlags.length ? { 'map-tools:player-history': highFlags.length } : undefined),
        [highFlags.length],
    );

    // Options for pill-based editors in EditForm
    const allTypeNames = useMemo(() => {
        if (!lootTypes) return [];
        const set = new Set<string>();
        for (const t of lootTypes) {
            const n = t && t.name ? String(t.name) : '';
            if (!n) continue;
            const lower = n.toLowerCase();
            if (n.startsWith('Land_') || n.startsWith('StaticObj_') || lower.startsWith('static_')) continue;
            set.add(n);
        }
        return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    }, [lootTypes]);

    const typeOptionsByCategory = useMemo(() => {
        if (!lootTypes) return {};
        const map: Record<string, string[]> = {};
        for (const t of lootTypes) {
            if (!t.name || !t.category) continue;
            if (!map[t.category]) map[t.category] = [];
            map[t.category].push(t.name);
        }
        return map;
    }, [lootTypes]);

    // View state
    const [editorID, setEditorID] = useState(() => localStorage.getItem('dayz-editor:id') || '');
    // Navigation is driven by the URL hash so a refresh / deep link restores the screen.
    const { view, navigate } = useHashRoute(); // e.g. 'cle', 'profiles', 'addons:expansion:airdrops'
    const [modal, setModal] = useState<string | null>(null); // 'export', 'unknowns', 'manage-definitions', 'new-group', 'new-type'
    const setView = useCallback((id: string) => {
        navigate(id);
        setModal(null);
    }, [navigate]);
    const [manageDefKind, setManageDefKind] = useState<'usage' | 'value' | 'tag' | null>(null);

    const [displayFilteredCount, setDisplayFilteredCount] = useState<number | null>(null);

    // Filtered types (name/displayName filtering is handled by TypesTable which has catalog access)
    const filteredTypes = useMemo(() => {
        if (!lootTypes) return [];
        return lootTypes.filter(t => {
            if (filters.category !== 'all') {
                if (filters.category === 'none' && t.category) return false;
                if (filters.category !== 'none' && t.category !== filters.category) return false;
            }
            if (filters.usage.length > 0) {
                if (filters.usage.includes('None')) {
                    if (t.usage && t.usage.length > 0) return false;
                } else if (!filters.usage.some(u => t.usage?.includes(u))) {
                    return false;
                }
            }
            if (filters.value.length > 0) {
                if (filters.value.includes('None')) {
                    if (t.value && t.value.length > 0) return false;
                } else if (!filters.value.some(v => t.value?.includes(v))) {
                    return false;
                }
            }
            if (filters.tag.length > 0 && !filters.tag.some(tg => t.tag?.includes(optToTag(tg)))) return false;
            
            if (filters.flags.length > 0) {
                if (filters.flags.includes('None')) {
                    if (Object.values(t.flags).some(v => v)) return false;
                } else if (!filters.flags.some(f => t.flags[f as keyof typeof t.flags])) {
                    return false;
                }
            }

            if (filters.groups.length > 0 && !filters.groups.includes(t.group || 'vanilla')) return false;

            if (filters.changeFilter !== 'all') {
                const isModified = storageDiff?.files[t.group || 'vanilla']?.[t.file || 'types']?.changedNames?.includes(t.name);
                if (filters.changeFilter === 'changed' && !isModified) return false;
                if (filters.changeFilter === 'unchanged' && isModified) return false;
            }

            return true;
        });
    }, [lootTypes, filters, storageDiff]);

    const selectedTypes = useMemo(() => {
        if (!lootTypes || selection.size === 0) return [];
        return lootTypes.filter(t => selection.has(t.name));
    }, [lootTypes, selection]);

    const handleSaveTypes = (apply: (t: Type) => Type) => {
        const next = (lootTypes || []).map(t => selection.has(t.name) ? apply(t) : t);
        pushHistory(next);
        setLootTypes(next);
    };

    const handleApplyUnknowns = ({ add, remove }: { add: any, remove: boolean }) => {
        resolveUnknowns.apply({ add, remove });
        setModal(null);
    };

    const onLogin = (id: string) => {
        setEditorID(id);
        localStorage.setItem('dayz-editor:id', id);
        setChangeEditorID(id);
    };

    const onSignOut = () => {
        setEditorID('');
        localStorage.removeItem('dayz-editor:id');
        setSelection(new Set());
    };

    if (!editorID) {
        return <EditorLogin onLogin={onLogin} />;
    }

    if (!selectedProfileId && !loading) {
        return (
            <div className="flex flex-col h-full bg-gray-50 dark:bg-gray-950">
                <BootProgress />
                <header className="bg-white border-b border-gray-200 px-8 py-6 dark:bg-gray-900 dark:border-gray-800">
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Welcome, {editorID}</h1>
                </header>
                <main className="flex-1 p-8 overflow-auto">
                    <ProfileManager 
                        profiles={profiles} 
                        selectedProfileId={selectedProfileId} 
                        onSelect={setSelectedProfileId} 
                    />
                </main>
            </div>
        );
    }

    return (
        <CatalogProvider selectedProfileId={selectedProfileId}>
        {/* contain:layout isolates descendant scroll containers' layout overflow from the
            viewport scroller. Without it, a large inner overflow-auto list (e.g. the Loadout
            Designer sidebar with hundreds of items) leaks its scrollHeight up to <html> in
            Chromium, producing a phantom document scrollbar past the fixed h-screen shell. */}
        <div className="flex h-screen bg-gray-50 overflow-hidden [contain:layout] font-sans text-gray-900 dark:bg-gray-950 dark:text-gray-100">
            <Sidebar
                activeTab={view}
                onTabChange={setView}
                editorID={editorID}
                onSignOut={onSignOut}
                selectedProfile={selectedProfile}
                onProfileClick={() => setView('profiles')}
                badges={navBadges}
            />

            <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
                <Breadcrumbs activeTab={view} navItems={NAV_ITEMS} />
                {/* Boot progress. Sits outside the per-view bodies so a reload straight into
                    the live map or loadout designer isn't silent while the pipeline runs. */}
                <BootProgress />
                {/* Global Warnings Banner */}
                {loadWarnings.length > 0 && (
                    <div className="flex flex-col shrink-0 gap-px bg-gray-200 dark:bg-gray-800">
                        <div className="bg-error-50 px-6 py-3 flex items-center gap-4 transition-all hover:bg-error-100/50 dark:bg-error-900/10 dark:hover:bg-error-900/20">
                            <div className="size-10 rounded-full bg-error-100 flex items-center justify-center text-error-600 shrink-0 dark:bg-error-900/30 dark:text-error-500">
                                <AlertTriangle size={20} />
                            </div>
                            <div className="flex-1">
                                <p className="text-sm font-bold text-error-900 dark:text-error-300">Configuration Issues</p>
                                <p className="text-sm text-error-700 dark:text-error-400">
                                    {loadWarnings.length === 1 ? String(loadWarnings[0]) : `${loadWarnings[0]} (+${loadWarnings.length - 1} more)`}
                                </p>
                            </div>
                            <Button variant="link-gray" className="text-error-600 hover:text-error-800 dark:text-error-400 dark:hover:text-error-300">
                                <X size={20} />
                            </Button>
                        </div>
                    </div>
                )}

                {view === 'profiles' ? (
                    <main className="flex-1 p-8 overflow-auto">
                        <div className="max-w-5xl mx-auto">
                            <div className="flex items-center justify-between mb-8">
                                <div>
                                    <h2 className="text-3xl font-bold text-gray-900 tracking-tight dark:text-white">Server Profiles</h2>
                                    <p className="text-gray-500 mt-1 dark:text-gray-400">Manage and switch between different server configurations.</p>
                                </div>
                                <Button variant="secondary-gray" onClick={() => setView('cle')}>Back to Editor</Button>
                            </div>
                            <ProfileManager 
                                profiles={profiles} 
                                selectedProfileId={selectedProfileId} 
                                onSelect={(id) => { setSelectedProfileId(id); setView('cle'); }} 
                            />
                        </div>
                    </main>
                ) : view === 'cle' ? (
                    <main className="flex-1 flex flex-col min-h-0 p-6 overflow-hidden">
                        {loading ? (
                            <div className="flex-1 flex flex-col items-center justify-center text-center">
                                <div className="size-12 border-4 border-primary-200 border-t-primary-600 rounded-full animate-spin mb-4" />
                                <p className="text-lg font-medium text-gray-900 dark:text-white">Loading mission data...</p>
                                <p className="text-sm text-gray-500 dark:text-gray-400">This may take a moment for large configurations.</p>
                            </div>
                        ) : error ? (
                            <div className="flex-1 flex flex-col items-center justify-center text-center p-8">
                                <div className="size-16 bg-error-100 rounded-2xl flex items-center justify-center text-error-600 mb-6">
                                    <AlertTriangle size={32} />
                                </div>
                                <h2 className="text-2xl font-bold text-gray-900 mb-2 dark:text-white">Failed to load data</h2>
                                <p className="text-gray-500 max-w-md mb-8 dark:text-gray-400">{error instanceof Error ? error.message : String(error)}</p>
                                <Button onClick={() => window.location.reload()}>Retry Connection</Button>
                            </div>
                        ) : (
                            <div className="flex-1 flex flex-col min-h-0 mx-auto w-full">
                                {/* Page Header */}
                                <div className="flex items-center justify-between mb-8">
                                    <div>
                                        <h1 className="text-3xl font-bold text-gray-900 tracking-tight dark:text-white">CLE Editor</h1>
                                        <p className="text-gray-500 mt-1 dark:text-gray-400">Manage loot types and economic settings for {selectedProfile?.name || 'Current Profile'}.</p>
                                        <SyncIndicator />
                                    </div>
                                    <div className="flex items-center gap-3">
                                        <div className="flex items-center bg-white border border-gray-200 rounded-xl shadow-sm p-1 dark:bg-gray-800 dark:border-gray-700">
                                            <Button 
                                                variant="tertiary" 
                                                size="sm" 
                                                disabled={!canUndo} 
                                                onClick={undo}
                                                title="Undo"
                                                className="w-9 h-9 p-0"
                                            >
                                                <Undo size={18} />
                                            </Button>
                                            <div className="w-px h-4 bg-gray-200 mx-1 dark:bg-gray-700" />
                                            <Button 
                                                variant="tertiary" 
                                                size="sm" 
                                                disabled={!canRedo} 
                                                onClick={redo}
                                                title="Redo"
                                                className="w-9 h-9 p-0"
                                            >
                                                <Redo size={18} />
                                            </Button>
                                        </div>
                                        <Button variant="secondary-gray" icon={FolderPlus} onClick={() => setModal('new-group')}>New group</Button>
                                        <Button variant="secondary-gray" icon={FilePlus} onClick={() => setModal('new-type')}>New type</Button>
                                        <Button variant="secondary-gray" icon={Download} onClick={() => setModal('export')}>Export</Button>
                                        <Button variant="secondary-gray" icon={RefreshCw} onClick={reloadFromFiles}>Reload</Button>
                                        <SectionSaveButton dirty={cleDirty} onSave={persistCleChanges} label="Save" />
                                    </div>
                                </div>

                                <div className="flex-1 flex gap-6 min-h-0">
                                    <aside className="w-80 shrink-0 h-full overflow-y-auto scrollbar-none">
                                        <Filters
                                            definitions={definitions!}
                                            groups={groups}
                                            filters={filters}
                                            onChange={setFilters}
                                            onManage={(kind) => { setManageDefKind(kind); setModal('manage-definitions'); }}
                                            matchingCount={displayFilteredCount ?? filteredTypes.length}
                                        />
                                    </aside>

                                    <div className="flex-1 flex flex-col min-w-0">
                                        <div className={cx(
                                            "flex-1 flex min-h-0 bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden dark:bg-gray-900 dark:border-gray-800",
                                            selection.size > 0 ? "gap-0" : ""
                                        )}>
                                            <div className={cx(
                                                "min-w-0 min-h-0 flex flex-col",
                                                selection.size > 0 ? "w-fit shrink-0" : "flex-1"
                                            )}>
                                                <TypesTable
                                                    types={filteredTypes}
                                                    selection={selection}
                                                    setSelection={setSelection}
                                                    lastClickedId={lastClickedId}
                                                    setLastClickedId={setLastClickedId}
                                                    unknowns={unknowns}
                                                    storageDiff={storageDiff}
                                                    showGroupColumn={filters.groups.length !== 1}
                                                    nameQuery={filters.name}
                                                    searchIn={filters.searchIn}
                                                    onFilteredCountChange={setDisplayFilteredCount}
                                                />
                                            </div>

                                            {selection.size > 0 && (
                                                <div className="flex-1 min-w-[500px] shrink-0 min-h-0 border-l border-gray-200 dark:border-gray-800 flex flex-col bg-gray-50 dark:bg-gray-950/20">
                                                    <EditForm
                                                        definitions={definitions!}
                                                        selectedTypes={selectedTypes}
                                                        onCancel={() => setSelection(new Set())}
                                                        onSave={handleSaveTypes}
                                                        typeOptions={allTypeNames}
                                                        typeOptionsByCategory={typeOptionsByCategory}
                                                        selectedProfileId={selectedProfileId}
                                                        selectedProfile={selectedProfile}
                                                        spawnableTypesByGroup={spawnableTypesByGroup}
                                                        setSpawnableTypesByGroup={setSpawnableTypesByGroup}
                                                        randomPresets={randomPresets}
                                                        globalsDefaults={globalsDefaults}
                                                        loadouts={loadouts}
                                                        spawnableDirty={spawnableDirty}
                                                        onSaveSpawnable={persistSpawnableChanges}
                                                        onShowOnMap={(classes) => navigate('map-tools:item-finder', { cls: classes.join(',') })}
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                    </main>
                ) : (
                    <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
                        {view === 'addons:expansion:traders' && (
                            <TraderEditorModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                isPanel={true}
                            />
                        )}
                        {view === 'addons:expansion:market-categories' && (
                            <MarketCategoryEditorModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                isPanel={true}
                            />
                        )}
                        {view === 'live:map' && (
                            <LiveMapView
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                missionName={selectedProfile?.missionName}
                                isPanel={true}
                                onOpenSettings={() => setView('profiles')}
                                loadouts={loadouts}
                            />
                        )}
                        {view === 'live:stats' && (
                            <ServerStatsView
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                isPanel={true}
                            />
                        )}
                        {view === 'live:leaderboard' && (
                            <LeaderboardView
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                isPanel={true}
                            />
                        )}
                        {view === 'map-tools:heatmap' && (
                            <HeatMapModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                missionName={selectedProfile?.missionName}
                                isPanel={true}
                            />
                        )}
                        {view === 'map-tools:item-scan' && (
                            <ItemScanModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                missionName={selectedProfile?.missionName}
                                isPanel={true}
                            />
                        )}
                        {view === 'map-tools:item-finder' && (
                            <ItemFinderView
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                missionName={selectedProfile?.missionName}
                                isPanel={true}
                            />
                        )}
                        {view === 'map-tools:player-history' && (
                            <PlayerHistoryView
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                missionName={selectedProfile?.missionName}
                                isPanel={true}
                                onOpenAdmRecords={() => setView('tools:adm')}
                            />
                        )}
                        {view === 'mission-files:random-presets' && (
                            <RandomPresetsModal
                                onClose={() => setView('cle')}
                                randomPresets={randomPresets}
                                setRandomPresets={setRandomPresets}
                                spawnableTypesByGroup={spawnableTypesByGroup}
                                setSpawnableTypesByGroup={setSpawnableTypesByGroup}
                                inline={true}
                                typeOptions={allTypeNames}
                                loadouts={loadouts}
                                onSave={persistRandomPresetsChanges}
                                dirty={randomPresetsDirty}
                            />
                        )}
                        {view === 'mission-files:spawnable-types' && (
                            <SpawnableTypesManager
                                spawnableFilesByGroup={spawnableFilesByGroup}
                                spawnableTypesByGroup={spawnableTypesByGroup}
                                setSpawnableTypesByGroup={setSpawnableTypesByGroup}
                                randomPresets={randomPresets}
                                globalsDefaults={globalsDefaults}
                                typeOptions={allTypeNames}
                                loadouts={loadouts}
                                onSave={persistSpawnableChanges}
                                dirty={spawnableDirty}
                                onViewCle={(group) => {
                                    setFilters(prev => ({
                                        ...prev,
                                        groups: group ? [group] : []
                                    }));
                                    setView('cle');
                                }}
                            />
                        )}
                        {view === 'loadout-designer' && (
                            <LoadoutDesigner
                                typeOptions={allTypeNames}
                                randomPresets={randomPresets}
                                spawnableTypesByGroup={spawnableTypesByGroup}
                                selectedProfileId={selectedProfileId}
                                loadouts={loadouts}
                                setLoadouts={setLoadouts}
                            />
                        )}
                        {view === 'tools:snapshots' && (
                            <SnapshotModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                inline={true}
                            />
                        )}
                        {view === 'tools:sync' && (
                            <SyncFromLiveView
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId!}
                                profileName={selectedProfile?.name}
                                onApplied={reloadFromFiles}
                                isPanel={true}
                            />
                        )}
                        {view === 'tools:adm' && (
                            <AdmRecordsModal 
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                isPanel={true}
                            />
                        )}
                        {view === 'tools:expansion:expansion-log' && (
                            <ExpansionLogModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                isPanel={true}
                            />
                        )}
                        {view === 'tools:stash-report' && (
                            <StashReportModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                missionName={selectedProfile?.missionName}
                                isPanel={true}
                                onOpenPlayerHistory={(pid, from, to) => navigate(
                                    'map-tools:player-history',
                                    { pid, from: String(Math.round(from)), to: String(Math.round(to)) },
                                )}
                            />
                        )}
                        {view === 'tools:lint' && (
                            <LintFilesModal
                                onClose={() => setView('cle')}
                                selectedProfileId={selectedProfileId}
                                isPanel={true}
                            />
                        )}
                        {view === 'addons:expansion:airdrops' && (
                            <ExpansionAirdropEditor
                                selectedProfileId={selectedProfileId!}
                                typeOptions={allTypeNames}
                                randomPresets={randomPresets}
                                loadouts={loadouts}
                                missionName={selectedProfile?.missionName}
                            />
                        )}
                        {view === 'addons:expansion:bases-territories' && (
                            <ExpansionBasesEditor
                                selectedProfileId={selectedProfileId!}
                                typeOptions={allTypeNames}
                                missionName={selectedProfile?.missionName}
                            />
                        )}
                        {view === 'addons:deerisle:carrier-loot' && (
                            <CarrierLootEditor
                                selectedProfileId={selectedProfileId!}
                                typeOptions={allTypeNames}
                            />
                        )}
                    </main>
                )}
            </div>

            {/* Modals */}
            {modal === 'export' && (
                <ExportModal 
                    onClose={() => setModal(null)} 
                    groups={groups} 
                    getGroupTypes={getGroupTypes}
                    getGroupFiles={getGroupFiles}
                />
            )}
            {unknowns.hasAny && modal === 'unknowns' && (
                <UnknownEntriesModal 
                    unknowns={unknowns} 
                    onApply={handleApplyUnknowns} 
                    onClose={() => setModal(null)} 
                />
            )}
            {summaryOpen && (
                <SummaryModal summary={summary!} onClose={closeSummary} />
            )}
            {modal === 'manage-definitions' && manageDefKind && (
                <ManageDefinitionsModal
                    kind={manageDefKind}
                    entries={definitions![`${manageDefKind}flags` as keyof typeof definitions] || definitions!.tags}
                    countRefs={(kind, entry) => {
                        return lootTypes?.filter(t => {
                            if (kind === 'usage') return t.usage?.includes(entry);
                            if (kind === 'value') return t.value?.includes(entry);
                            if (kind === 'tag') return t.tag?.includes(optToTag(entry));
                            return false;
                        }).length || 0;
                    }}
                    removeEntry={(kind, entry) => manage.removeEntry(kind, entry)}
                    addEntry={(kind, entry) => manage.addEntry(kind, entry)}
                    onClose={() => { setModal(null); setManageDefKind(null); }}
                />
            )}
            {modal === 'new-group' && (
                <NewGroupModal
                    groups={groups}
                    onCreate={addGroup}
                    onCreated={(group) => {
                        setModal(null);
                        setFilters(prev => ({ ...prev, groups: [group] }));
                    }}
                    onClose={() => setModal(null)}
                />
            )}
            {modal === 'new-type' && (
                <NewTypeModal
                    groups={groups.filter(g => g !== 'vanilla' && g !== 'vanilla_overrides')}
                    getGroupFiles={getGroupFiles}
                    categories={definitions?.categories || []}
                    existingNames={(lootTypes || []).map(t => t.name)}
                    initialGroup={filters.groups.length === 1 ? filters.groups[0] : undefined}
                    onCreate={addType}
                    onCreated={(type) => {
                        setModal(null);
                        setFilters(prev => ({ ...prev, name: '', groups: type.group ? [type.group] : prev.groups }));
                        setSelection(new Set([type.name]));
                    }}
                    onClose={() => setModal(null)}
                />
            )}
        </div>
        </CatalogProvider>
    );
}

function optToTag(opt: string) {
    return opt;
}
