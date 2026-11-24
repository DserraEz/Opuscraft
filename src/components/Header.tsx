import React from 'react';
import type { AppView, JobRecord } from '../types/opuscraft';

interface HeaderProps {
  currentView: AppView;
  onNavigate: (view: AppView) => void;
  activeJob: JobRecord | null;
}

const NAV_ITEMS: Array<{ id: AppView; label: string; requiresJob?: boolean }> = [
  { id: 'home', label: 'Início' },
  { id: 'import', label: 'Importar' },
  { id: 'processing', label: 'Processamento', requiresJob: true },
  { id: 'results', label: 'Resultados', requiresJob: true },
  { id: 'editor', label: 'Editor', requiresJob: true },
  { id: 'export', label: 'Exportar', requiresJob: true },
];

export const Header: React.FC<HeaderProps> = ({
  currentView,
  onNavigate,
  activeJob,
}) => {
  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#090A0F]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-8 px-6 py-3.5">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded"
        >
          Opus<span className="text-violet-400">Craft</span>
        </button>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Navegação principal"
          className="hidden md:flex items-center gap-6 overflow-x-auto"
        >
          {NAV_ITEMS.map((item) => {
            const disabled = Boolean(item.requiresJob && !activeJob);
            const active = currentView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                onClick={() => onNavigate(item.id)}
                className={`relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded ${
                  active
                    ? 'text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-gradient-to-r from-violet-500 to-blue-500" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('import')}
            className="rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            Novo Vídeo
          </button>
        </div>
      </div>

      {/* Compact mobile navigation row */}
      <nav
        aria-label="Navegação móvel"
        className="flex md:hidden items-center gap-4 overflow-x-auto border-t border-white/5 px-4 py-2"
      >
        {NAV_ITEMS.map((item) => {
          const disabled = Boolean(item.requiresJob && !activeJob);
          const active = currentView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              onClick={() => onNavigate(item.id)}
              className={`text-xs font-medium whitespace-nowrap shrink-0 py-1 px-2 rounded cursor-pointer disabled:opacity-35 ${
                active
                  ? 'bg-violet-600/20 text-violet-300'
                  : 'text-slate-400'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
};
