import { AlertCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { EditorView } from './components/EditorView';
import { ExportView } from './components/ExportView';
import { Header } from './components/Header';
import { HomeView } from './components/HomeView';
import { ImportView } from './components/ImportView';
import { ProcessingView } from './components/ProcessingView';
import { ResultsView } from './components/ResultsView';
import {
  deleteJob,
  getJob,
  listJobs,
  retryJob,
} from './services/apiClient';
import type { AppView, JobRecord } from './types/opuscraft';

const STORAGE_JOB_KEY = 'opuscraft_active_job_id';
const STORAGE_VIEW_KEY = 'opuscraft_active_view';
const STORAGE_CLIP_KEY = 'opuscraft_selected_clip_id';

export function App() {
  const [currentView, setCurrentView] = useState<AppView>('home');
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [activeJob, setActiveJob] = useState<JobRecord | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const refreshJobsList = useCallback(async () => {
    try {
      const data = await listJobs();
      setJobs(data.jobs);
      setConnectionError(null);
      return data.jobs;
    } catch (err) {
      setConnectionError(
        err instanceof Error
          ? err.message
          : 'Erro ao carregar projetos salvos do servidor.'
      );
      return [];
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  // Restore last active job & view across page refresh
  useEffect(() => {
    let mounted = true;
    (async () => {
      const loadedJobs = await refreshJobsList();
      if (!mounted) return;
      const savedJobId = localStorage.getItem(STORAGE_JOB_KEY);
      const savedView = localStorage.getItem(STORAGE_VIEW_KEY) as AppView | null;
      if (savedJobId) {
        const match = loadedJobs.find((j) => j.id === savedJobId);
        if (match) {
          setActiveJob(match);
          const savedClipId = localStorage.getItem(STORAGE_CLIP_KEY);
          if (savedClipId && match.clips.some((c) => c.id === savedClipId)) {
            setSelectedClipId(savedClipId);
          } else if (match.clips.length > 0) {
            setSelectedClipId(match.clips[0].id);
          }
          if (savedView && savedView !== 'import') {
            setCurrentView(savedView);
          } else {
            setCurrentView(
              match.status === 'completed' ? 'results' : 'processing'
            );
          }
        } else {
          localStorage.removeItem(STORAGE_JOB_KEY);
          localStorage.removeItem(STORAGE_CLIP_KEY);
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshJobsList]);

  // Persist navigation state
  useEffect(() => {
    localStorage.setItem(STORAGE_VIEW_KEY, currentView);
    if (activeJob) {
      localStorage.setItem(STORAGE_JOB_KEY, activeJob.id);
    }
    if (selectedClipId) {
      localStorage.setItem(STORAGE_CLIP_KEY, selectedClipId);
    }
  }, [currentView, activeJob, selectedClipId]);

  // Poll active job status when queued or processing
  useEffect(() => {
    if (
      !activeJob ||
      (activeJob.status !== 'queued' && activeJob.status !== 'processing')
    ) {
      return;
    }

    const interval = setInterval(async () => {
      try {
        const { job: updated } = await getJob(activeJob.id);
        setConnectionError(null);
        setActiveJob(updated);
        setJobs((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item))
        );
        if (updated.status === 'completed' && updated.clips.length > 0) {
          setSelectedClipId((prev) => prev || updated.clips[0].id);
        }
      } catch {
        setConnectionError(
          'Perda temporária de conexão com o servidor. Tentando reconectar...'
        );
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [activeJob?.id, activeJob?.status]);

  const handleJobStarted = (job: JobRecord) => {
    setActiveJob(job);
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
    setCurrentView('processing');
  };

  const handleSelectJob = async (job: JobRecord, targetView: AppView) => {
    try {
      const { job: fresh } = await getJob(job.id);
      setActiveJob(fresh);
      if (fresh.clips.length > 0) {
        setSelectedClipId(fresh.clips[0].id);
      }
      setCurrentView(targetView);
    } catch {
      setActiveJob(job);
      setCurrentView(targetView);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await deleteJob(jobId);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      if (activeJob?.id === jobId) {
        setActiveJob(null);
        setSelectedClipId(null);
        localStorage.removeItem(STORAGE_JOB_KEY);
        if (currentView !== 'home' && currentView !== 'import') {
          setCurrentView('home');
        }
      }
    } catch (err) {
      setConnectionError(
        err instanceof Error ? err.message : 'Erro ao excluir projeto.'
      );
    }
  };

  const handleRetry = async () => {
    if (!activeJob) return;
    setRetrying(true);
    try {
      const { job: restarted } = await retryJob(activeJob.id);
      setActiveJob(restarted);
      setJobs((prev) =>
        prev.map((j) => (j.id === restarted.id ? restarted : j))
      );
    } catch (err) {
      setConnectionError(
        err instanceof Error
          ? err.message
          : 'Não foi possível reiniciar o processamento.'
      );
    } finally {
      setRetrying(false);
    }
  };

  const handleEditClip = (clipId: string) => {
    setSelectedClipId(clipId);
    setCurrentView('editor');
  };

  const handleJobUpdated = (updated: JobRecord) => {
    setActiveJob(updated);
    setJobs((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item))
    );
  };

  return (
    <div className="min-h-screen bg-[#090A0F] text-slate-100 flex flex-col">
      <Header
        currentView={currentView}
        onNavigate={setCurrentView}
        activeJob={activeJob}
      />

      {connectionError && (
        <div className="mx-auto mt-4 w-full max-w-[1280px] px-6">
          <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>{connectionError}</span>
          </div>
        </div>
      )}

      <main className="flex-1">
        {currentView === 'home' && (
          <HomeView
            jobs={jobs}
            loadingJobs={loadingJobs}
            onStartNew={() => setCurrentView('import')}
            onSelectJob={(job, view) => void handleSelectJob(job, view)}
            onDeleteJob={(id) => void handleDeleteJob(id)}
          />
        )}

        {currentView === 'import' && (
          <ImportView onJobStarted={handleJobStarted} />
        )}

        {currentView === 'processing' && activeJob && (
          <ProcessingView
            job={activeJob}
            retrying={retrying}
            onRetry={() => void handleRetry()}
            onJobUpdated={handleJobUpdated}
            onNavigate={setCurrentView}
          />
        )}

        {currentView === 'results' && activeJob && (
          <ResultsView
            job={activeJob}
            onEditClip={handleEditClip}
            onJobUpdated={handleJobUpdated}
            onNavigate={setCurrentView}
          />
        )}

        {currentView === 'editor' && activeJob && (
          <EditorView
            job={activeJob}
            selectedClipId={selectedClipId}
            onSelectClip={setSelectedClipId}
            onJobUpdated={handleJobUpdated}
            onBackToResults={() => setCurrentView('results')}
          />
        )}

        {currentView === 'export' && activeJob && (
          <ExportView
            job={activeJob}
            onEditClip={handleEditClip}
            onJobUpdated={handleJobUpdated}
          />
        )}
      </main>
    </div>
  );
}

export default App;
