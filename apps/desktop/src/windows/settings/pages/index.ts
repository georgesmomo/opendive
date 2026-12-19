import type { ComponentType } from 'react';
import type { SettingsPageId } from '@/app/bus';
import { AboutPage } from './AboutPage';
import { CapturePage } from './CapturePage';
import { GeneralPage } from './GeneralPage';
import { GetStartedPage } from './GetStartedPage';
import { HistoryPage } from './HistoryPage';
import { InstructionsPage } from './InstructionsPage';
import { ModelsPage } from './ModelsPage';
import { ProvidersPage } from './ProvidersPage';
import { SafetyPage } from './SafetyPage';
import { ShortcutsPage } from './ShortcutsPage';
import { SkillsPage } from './SkillsPage';
import { VoicePage } from './VoicePage';

/** One component per settings page id. The settings shell renders `settingsPageComponents[id]`. */
export const settingsPageComponents: Record<SettingsPageId, ComponentType> = {
  general: GeneralPage,
  'get-started': GetStartedPage,
  providers: ProvidersPage,
  models: ModelsPage,
  capture: CapturePage,
  voice: VoicePage,
  shortcuts: ShortcutsPage,
  safety: SafetyPage,
  skills: SkillsPage,
  instructions: InstructionsPage,
  history: HistoryPage,
  about: AboutPage,
};
