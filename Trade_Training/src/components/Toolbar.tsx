import {
  ChartCandlestick,
  SlidersHorizontal,
  Sun,
  Moon,
  Expand,
  ChartNoAxesColumnIncreasing,
  Crosshair,
  Minus,
  MoveVertical,
  TrendingUp,
  Square,
  Ruler,
  Trash2,
  ListMinus,
  Eraser,
  Languages,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { ChartTool } from './chart';
import type { Labels } from '../i18n/workspace';

type Icon = ComponentType<{ size?: number; strokeWidth?: number }>;
export function IconButton({
  label,
  Icon,
  onClick,
  active = false,
  testid,
  disabled = false,
}: {
  label: string;
  Icon: Icon;
  onClick: () => void;
  active?: boolean;
  testid?: string;
  disabled?: boolean;
}) {
  return (
    <button
      className={'icon-button' + (active ? ' selected' : '')}
      type="button"
      title={label}
      aria-label={label}
      data-testid={testid}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon size={18} strokeWidth={1.7} />
    </button>
  );
}
export function Header({
  t,
  theme,
  lang,
  onStats,
  onSettings,
  onLang,
  onTheme,
  onFullscreen,
}: {
  t: Labels;
  theme: string;
  lang: string;
  onStats: () => void;
  onSettings: () => void;
  onLang: () => void;
  onTheme: () => void;
  onFullscreen: () => void;
}) {
  return (
    <header className="topbar">
      <div className="wordmark">
        <img src="./mark.svg" alt="" width="32" height="32" />
        <span>
          Trade <strong>Training</strong>
        </span>
      </div>
      <nav className="topnav" aria-label={t.workspace}>
        <button
          className="nav-current"
          aria-current="page"
          onClick={() => document.getElementById('workbench')?.focus()}
        >
          <ChartCandlestick size={16} />
          {t.training}
        </button>
        <button onClick={onStats} data-testid="nav-stats">
          <ChartNoAxesColumnIncreasing size={16} />
          {t.statistics}
        </button>
      </nav>
      <div className="top-actions">
        <button
          className="language-button"
          onClick={onLang}
          aria-label={lang === 'ja' ? 'Switch to English' : '日本語に切り替え'}
        >
          <Languages size={16} />
          <span>{lang === 'ja' ? 'JA' : 'EN'}</span>
        </button>
        <IconButton label={t.theme} Icon={theme === 'dark' ? Sun : Moon} onClick={onTheme} />
        <IconButton label={t.settings} testid="settings" Icon={SlidersHorizontal} onClick={onSettings} />
        <span className="top-divider" />
        <IconButton label={t.expand} Icon={Expand} onClick={onFullscreen} />
      </div>
    </header>
  );
}
const tools = [
  ['cursor', 'cursor', Crosshair],
  ['trend', 'trend', TrendingUp],
  ['horizontal', 'horizontal', Minus],
  ['vertical', 'vertical', MoveVertical],
  ['fibonacci', 'fibonacci', ListMinus],
  ['rectangle', 'rectangle', Square],
  ['measure', 'measure', Ruler],
] as const;
export function DrawingRail({
  t,
  tool,
  onTool,
  onDelete,
  onClear,
}: {
  t: Labels;
  tool: ChartTool;
  onTool: (tool: ChartTool) => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  return (
    <aside className="drawing-rail" aria-label={t.chart}>
      {tools.map(([id, key, Icon]) => (
        <IconButton
          key={id}
          Icon={Icon}
          label={t[key]}
          testid={'tool-' + id}
          active={id === tool}
          onClick={() => onTool(id)}
        />
      ))}
      <i />
      <IconButton Icon={Eraser} label={t.remove} onClick={onDelete} />
      <IconButton Icon={Trash2} label={t.clear} onClick={onClear} />
    </aside>
  );
}
